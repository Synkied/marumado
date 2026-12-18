import os
from datetime import datetime, timedelta, timezone
from pathlib import Path

from django.http import HttpResponse
from rest_framework import status, viewsets
from rest_framework.decorators import action, api_view, permission_classes
from rest_framework.permissions import AllowAny
from rest_framework.response import Response

import json
import re

import httpx
import psutil

from . import auth, characters, checks, daily, discovery, drops, files, herdr, land, machines, monitor, opener, overview, places, plans, pulse, recap, reminders, rhythm, rhythm_stats, security, tasks, transcripts, watch, weather
from .models import AgentSource, Machine, Pin, Plan, Project, Reminder, RhythmEdit, ScanRoot, Skill, Task, UptimeCheck
from .serializers import AgentSourceSerializer, MachineSerializer, PlanSerializer, ProjectSerializer, SkillSerializer, TaskEventSerializer, TaskSerializer, UptimeCheckSerializer

RECENT_CHECKS = 30


@api_view(['GET', 'POST', 'DELETE'])
@permission_classes([AllowAny])
def auth_view(request):
    """GET: is this browser logged in. POST {token}: log in with the password or the access token. DELETE: log out."""
    if request.method == 'GET':
        return Response({'authenticated': auth.session_ok(request.session), 'password': bool(auth.password_hash())})
    if request.headers.get(auth.CSRF_HEADER) != '1':
        return Response({'detail': f'Missing the {auth.CSRF_HEADER} header.'}, status=403)
    if request.method == 'DELETE':
        request.session.flush()
        return HttpResponse(status=204)
    given = request.data.get('token') if isinstance(request.data, dict) else None
    try:
        ok = isinstance(given, str) and auth.try_login(request.META.get('REMOTE_ADDR', ''), given.strip())
    except auth.Locked as exc:
        return Response({'detail': str(exc)}, status=429)
    if not ok:
        return Response({'detail': "That isn't this Marumado's password or access token."}, status=403)
    auth.log_in(request.session)
    return HttpResponse(status=204)


def _runtime(projects: list[Project]) -> dict[int, dict]:
    """Which ports and containers belong to which project."""
    out = {p.id: {'ports': [], 'containers': []} for p in projects}
    for port in monitor.snapshot('ports'):
        p = discovery.project_for_path(port['cwd'], projects)
        if p:
            out[p.id]['ports'].append({k: port[k] for k in ('port', 'address', 'pid', 'process')})
    for c in monitor.snapshot('docker')['containers']:
        p = discovery.project_for_path(c['working_dir'], projects)
        if p:
            out[p.id]['containers'].append({k: c[k] for k in ('id', 'name', 'status', 'health', 'ports')})
    return out


def _with_status(projects: list[Project]) -> list[dict]:
    runtime = _runtime(projects)
    elsewhere = places.by_project(projects)
    rows = []
    context = {'folder_sources': herdr.folder_sources()}
    for p in projects:
        data = ProjectSerializer(p, context=context).data
        checks = {'local': [], 'online': []}
        for c in p.recent_checks:
            if len(checks[c.target]) < RECENT_CHECKS:
                checks[c.target].append(c)
        data['status'] = {
            t: {
                'latest': UptimeCheckSerializer(cs[0]).data if cs else None,
                'latency': [c.latency_ms for c in reversed(cs)],
                'uptime_percent': round(sum(c.ok for c in cs) / len(cs) * 100, 1) if cs else None,
            }
            for t, cs in checks.items()
        }
        rt = runtime[p.id]
        data['running'] = bool(rt['ports'] or any(c['status'] == 'running' for c in rt['containers']))
        data['runtime'] = rt
        port = next((x['port'] for x in rt['ports']), None) or next(
            (b['host_port'] for c in rt['containers'] for b in c['ports']), None)
        data['suggested_local_url'] = f'http://localhost:{port}' if port and not p.local_url else ''
        # Where else it runs: the other machines whose Marumado reports it (core/places.py).
        data['places'] = elsewhere[p.id]
        rows.append(data)
    return rows


class ProjectViewSet(viewsets.ModelViewSet):
    serializer_class = ProjectSerializer

    def get_queryset(self):
        qs = Project.objects.all()
        if self.request.query_params.get('hidden') != '1' and self.action == 'list':
            qs = qs.filter(hidden=False)
        return qs

    def _load(self, projects):
        projects = list(projects)
        since = datetime.now(timezone.utc) - timedelta(hours=6)
        recent = UptimeCheck.objects.filter(project__in=projects, checked_at__gte=since).order_by('-checked_at')
        by_project: dict[int, list] = {}
        for c in recent:
            by_project.setdefault(c.project_id, []).append(c)
        for p in projects:
            p.recent_checks = by_project.get(p.id, [])
        return _with_status(projects)

    def list(self, request):
        return Response(self._load(self.get_queryset()))

    def retrieve(self, request, pk=None):
        return Response(self._load([self.get_object()])[0])

    def destroy(self, request, pk=None):
        project = self.get_object()
        if project.source == Project.SOURCE_SCAN and project.path:
            # A rescan would bring it back, so hide it instead.
            project.hidden = True
            project.save(update_fields=['hidden', 'updated_at'])
        else:
            project.delete()
        return Response(status=status.HTTP_204_NO_CONTENT)

    @action(detail=False, methods=['post'])
    def scan(self, request):
        return Response(discovery.scan())

    @action(detail=True, methods=['post'])
    def check(self, request, pk=None):
        monitor.run_uptime_checks([self.get_object()])
        return self.retrieve(request, pk)

    @action(detail=True, methods=['get'])
    def history(self, request, pk=None):
        checks = self.get_object().checks.all()[:200]
        return Response(UptimeCheckSerializer(checks, many=True).data)


class SkillViewSet(viewsets.ModelViewSet):
    serializer_class = SkillSerializer
    queryset = Skill.objects.all()


class TaskViewSet(viewsets.ModelViewSet):
    """The to-do list. A task can be handed to a coding agent in Herdr, which Marumado then follows (core/tasks.py)."""

    serializer_class = TaskSerializer

    def get_queryset(self):
        """The list leaves archived tasks out; ?archived=1 lists only them."""
        qs = Task.objects.select_related('project')
        if self.action == 'list':
            qs = qs.filter(archived_at__isnull=self.request.query_params.get('archived') != '1')
        return qs

    def retrieve(self, request, pk=None):
        task = self.get_object()
        return Response({**TaskSerializer(task).data, 'events': TaskEventSerializer(task.events.all(), many=True).data})

    def perform_create(self, serializer):
        task = serializer.save()
        tasks.event(task, 'created', 'Added to the list')

    @action(detail=True, methods=['post'])
    def assign(self, request, pk=None):
        """{pane_id, source}: give it to that open agent. {kind, source}: start a new agent of that kind in the project's folder,
        in that source (where Herdr runs; 0, the default, is the one set in .env)."""
        if herdr.terminal_mode() != 'control':
            return Response({'detail': 'Giving tasks to agents is turned off (MARUMADO_HERDR_TERMINAL).'}, status=403)
        task = self.get_object()
        if task.live:
            return Response({'detail': 'An agent is already on it. Mark it done or move it back to do first.'}, status=409)
        pane_id, kind, source = request.data.get('pane_id') or '', request.data.get('kind') or '', request.data.get('source') or 0
        if not isinstance(pane_id, str) or not isinstance(kind, str) or not isinstance(source, int):
            return Response({'detail': 'Send pane_id or kind, and the source.'}, status=400)
        try:
            tasks.assign(task, pane_id, kind, source)
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=400)
        except RuntimeError as exc:
            return Response({'detail': str(exc)}, status=502)
        return self.retrieve(request, pk)

    @action(detail=True, methods=['post'])
    def follow(self, request, pk=None):
        """{pane_id, source}: the task is what that agent is already doing. Nothing is sent to it; it is followed from now on."""
        task = self.get_object()
        if task.live:
            return Response({'detail': 'An agent is already on it.'}, status=409)
        pane_id, source = request.data.get('pane_id') or '', request.data.get('source') or 0
        if not isinstance(pane_id, str) or not isinstance(source, int):
            return Response({'detail': 'Send pane_id and the source.'}, status=400)
        try:
            tasks.follow(task, pane_id, source)
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=400)
        except RuntimeError as exc:
            return Response({'detail': str(exc)}, status=502)
        return self.retrieve(request, pk)

    @action(detail=True, methods=['get'])
    def trace(self, request, pk=None):
        """What the agent thought and did for this task, from step `from` on (core/transcripts.py)."""
        try:
            start = max(0, int(request.query_params.get('from', 0)))
        except ValueError:
            start = 0
        try:
            return Response(tasks.trace(self.get_object(), start))
        except ValueError as exc:
            return Response({'found': False, 'reason': str(exc), 'steps': [], 'total': 0})
        except RuntimeError as exc:
            return Response({'detail': str(exc)}, status=502)

    @action(detail=True, methods=['post'])
    def done(self, request, pk=None):
        tasks.mark_done(self.get_object())
        return self.retrieve(request, pk)

    @action(detail=True, methods=['post'])
    def review(self, request, pk=None):
        tasks.to_review(self.get_object())
        return self.retrieve(request, pk)

    @action(detail=True, methods=['post'])
    def reopen(self, request, pk=None):
        tasks.reopen(self.get_object())
        return self.retrieve(request, pk)

    @action(detail=True, methods=['post'])
    def archive(self, request, pk=None):
        try:
            tasks.archive(self.get_object())
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=400)
        return self.retrieve(request, pk)

    @action(detail=True, methods=['post'])
    def restore(self, request, pk=None):
        tasks.restore(self.get_object())
        return self.retrieve(request, pk)

    @action(detail=False, methods=['post'], url_path='archive-done')
    def archive_done(self, request):
        """Archive every done task at once."""
        done = list(Task.objects.filter(state=Task.DONE, archived_at__isnull=True))
        for task in done:
            tasks.archive(task)
        return Response({'archived': len(done), 'ids': [t.id for t in done]})

    @action(detail=False, methods=['post'], url_path='done-reviewed')
    def done_reviewed(self, request):
        """Mark every task to review done at once."""
        review = list(Task.objects.filter(state=Task.REVIEW, archived_at__isnull=True))
        for task in review:
            tasks.mark_done(task)
        return Response({'done': len(review)})

    @action(detail=True, methods=['post'])
    def go(self, request, pk=None):
        """The owner's go for a plan's step that asks for it before starting."""
        task = self.get_object()
        if not task.plan_id or task.state != Task.QUEUED:
            return Response({'detail': 'Only a queued step of a plan waits for a go.'}, status=400)
        plans.go(task)
        plans.advance()
        return self.retrieve(request, pk)


    # ---- reviewing and landing the agent's work (core/land.py), and its plan's check (core/checks.py)

    def _do(self, request, pk, work):
        try:
            said = work(self.get_object())
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=400)
        except herdr.TimedOut as exc:
            return Response({'detail': str(exc)}, status=504)
        except RuntimeError as exc:
            return Response({'detail': str(exc)}, status=502)
        task = self.get_object()
        return Response({**TaskSerializer(task).data, 'events': TaskEventSerializer(task.events.all(), many=True).data,
                         'said': said if isinstance(said, str) else ''})

    @action(detail=True, methods=['get'])
    def work(self, request, pk=None):
        """What the agent's work is: its branch or the project's folder, its commits and changed files. `?path=`: one
        file's diff."""
        task = self.get_object()
        try:
            path = request.query_params.get('path')
            return Response(land.diff(task, path) if path is not None else land.review(task))
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=400)
        except RuntimeError as exc:
            return Response({'detail': str(exc)}, status=502)

    @action(detail=True, methods=['post'])
    def merge(self, request, pk=None):
        """{clean_up}: merge its branch into the project's (then remove its worktree and branch, by default)."""
        return self._do(request, pk, lambda t: land.merge(t, clean_up=request.data.get('clean_up', True) is not False))

    @action(detail=True, methods=['post'])
    def pr(self, request, pk=None):
        """Push its branch and open a pull request for it."""
        return self._do(request, pk, land.pull_request)

    @action(detail=True, methods=['post'])
    def discard(self, request, pk=None):
        """Throw its branch and worktree away; the task goes back to To do."""
        return self._do(request, pk, land.discard)

    @action(detail=True, methods=['post'])
    def feedback(self, request, pk=None):
        """{text}: send it back to its agent with what to change."""
        text = request.data.get('text')
        if not isinstance(text, str) or not text.strip():
            return Response({'detail': 'Write what to change.'}, status=400)
        if herdr.terminal_mode() != 'control':
            return Response({'detail': 'Giving tasks to agents is turned off (MARUMADO_HERDR_TERMINAL).'}, status=403)
        return self._do(request, pk, lambda t: tasks.send_back(t, text.strip()))

    @action(detail=True, methods=['post'])
    def check(self, request, pk=None):
        """Run its plan's check again."""
        return self._do(request, pk, checks.again)


class PlanViewSet(viewsets.ModelViewSet):
    """Steps for agents to take over on their own, in order or side by side (core/plans.py)."""

    serializer_class = PlanSerializer

    def get_queryset(self):
        """The list leaves archived plans out; ?archived=1 lists only them."""
        qs = Plan.objects.select_related('project').prefetch_related('steps__project')
        if self.action == 'list':
            qs = qs.filter(archived_at__isnull=self.request.query_params.get('archived') != '1')
        return qs

    def perform_destroy(self, instance):
        plans.dissolve(instance)
        instance.delete()

    def perform_update(self, serializer):
        had = serializer.instance.check_command.strip()
        plan = serializer.save()
        if plan.check_command.strip() and not had:
            checks.skip_finished(plan)

    @action(detail=True, methods=['post'])
    def arrange(self, request, pk=None):
        """{rows: [[task id, …], …]}: the steps, row by row; a row's steps run side by side. Tasks named join the
        plan; its steps left out go back to the ideas."""
        layout = request.data.get('rows')
        if not isinstance(layout, list) or not all(isinstance(r, list) and all(isinstance(i, int) for i in r) for r in layout):
            return Response({'detail': 'Send rows: lists of task ids.'}, status=400)
        try:
            plans.arrange(self.get_object(), layout)
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=400)
        return Response(PlanSerializer(self.get_object()).data)

    @action(detail=True, methods=['post'])
    def add(self, request, pk=None):
        """{prompt, title?, row?, ask?}: a new step, beside the steps of `row` (an index), or in a new row at the end;
        `ask`: it waits for the owner's go when its turn comes. Without a title, one is made from the prompt."""
        plan = self.get_object()
        made = TaskSerializer(data={'title': request.data.get('title', ''), 'prompt': request.data.get('prompt', ''), 'project': plan.project_id,
                                    'ask': bool(request.data.get('ask'))})
        made.is_valid(raise_exception=True)
        layout = [[t.id for t in row] for row in plans.rows(plan)]
        task = made.save()
        tasks.event(task, 'created', f'Added to “{plan.title}”')
        row = request.data.get('row')
        if isinstance(row, int) and 0 <= row < len(layout):
            layout[row].append(task.id)
        else:
            layout.append([task.id])
        plans.arrange(plan, layout)
        return Response(PlanSerializer(self.get_object()).data, status=201)

    @action(detail=True, methods=['post'])
    def start(self, request, pk=None):
        if herdr.terminal_mode() != 'control':
            return Response({'detail': 'Giving tasks to agents is turned off (MARUMADO_HERDR_TERMINAL).'}, status=403)
        plan = self.get_object()
        if not plan.steps.exists():
            return Response({'detail': 'Add a step first.'}, status=400)
        plans.start(plan)
        plans.advance()
        return Response(PlanSerializer(self.get_object()).data)

    @action(detail=True, methods=['post'])
    def pause(self, request, pk=None):
        plans.pause(self.get_object())
        return Response(PlanSerializer(self.get_object()).data)

    @action(detail=True, methods=['post'])
    def archive(self, request, pk=None):
        try:
            plans.archive(self.get_object())
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=400)
        return Response(PlanSerializer(self.get_object()).data)

    @action(detail=True, methods=['post'])
    def restore(self, request, pk=None):
        plans.restore(self.get_object())
        return Response(PlanSerializer(self.get_object()).data)


class MachineViewSet(viewsets.ModelViewSet):
    """The machines Marumado shows, this one first. Saving or removing one starts or stops its tunnel."""

    serializer_class = MachineSerializer
    queryset = Machine.objects.all()

    def list(self, request):
        return Response([machines.local_status(monitor.snapshot('system'), overview.digest(), monitor.snapshot('history')), *machines.statuses()])

    def retrieve(self, request, pk=None):
        machine = self.get_object()
        tunnel = machines.get(machine.id)
        return Response(tunnel.status() if tunnel else {**MachineSerializer(machine).data, 'state': 'connecting'})

    def perform_create(self, serializer):
        serializer.save()
        machines.sync()

    def perform_update(self, serializer):
        serializer.save()
        machines.sync()

    def perform_destroy(self, instance):
        Project.objects.filter(agent_source=herdr.MACHINE_BASE + instance.id).update(agent_source=None)
        herdr.forget_folder_source(herdr.MACHINE_BASE + instance.id)
        instance.delete()
        machines.sync()


@api_view(['POST'])
def machine_retry(request, pk: int):
    """Reconnect to a machine now, instead of waiting for the next automatic try."""
    tunnel = machines.get(pk)
    if tunnel is None:
        return Response({'detail': 'No such machine.'}, status=404)
    tunnel.retry()
    return Response(tunnel.status())


@api_view(['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])
def machine_proxy(request, pk: int, rest: str):
    """/api/machines/<id>/<path>: the same call, answered by that machine's Marumado through its tunnel."""
    tunnel = machines.get(pk)
    if tunnel is None or rest.startswith('machines'):
        return Response({'detail': 'No such machine.'}, status=404)
    # This Marumado's own token stays here; the tunnel adds the other machine's.
    query = request._request.GET.copy()
    query.pop('token', None)
    try:
        res = tunnel.request(request.method, rest, query.urlencode(), request.body, request.content_type,
                             timeout=10 if request.method == 'GET' else 30)
    except machines.Unavailable as exc:
        return Response({'detail': str(exc), 'machine': tunnel.name}, status=503)
    if res.status_code == 204:
        return HttpResponse(status=204)
    content = res.content
    if request.method == 'GET' and res.status_code == 200 and (rest in ('ports', 'docker', 'processes') or re.fullmatch(r'processes/\d+', rest)):
        content = _as_our_projects(rest, content)
    ctype = res.headers.get('content-type', 'application/json')
    if ctype.split(';')[0].strip().lower() != 'application/json':
        ctype = 'application/json'  # the proxied API only returns JSON; never let a compromised machine serve HTML on our origin
    resp = HttpResponse(content, status=res.status_code, content_type=ctype)
    resp['X-Content-Type-Options'] = 'nosniff'
    resp['Content-Security-Policy'] = "default-src 'none'"
    return resp


def _as_our_projects(rest: str, content: bytes) -> bytes:
    """Another machine's ports, containers or processes name its own projects (which it rarely has); projects live
    here, so each row is linked to one of ours instead, by its folder or Compose project name."""
    try:
        data = json.loads(content)
    except ValueError:
        return content
    projects = list(Project.objects.filter(kind=Project.KIND_PROJECT))
    ref = lambda p: {'id': p.id, 'name': p.name} if p else None  # noqa: E731
    if rest == 'ports' and isinstance(data, list):
        for r in data:
            r['project'] = ref(discovery.project_by_name(r.get('cwd') or '', '', projects))
    elif rest == 'docker' and isinstance(data, dict):
        for c in data.get('containers') or []:
            c['project'] = ref(discovery.project_by_name(c.get('working_dir') or '', c.get('compose_project') or '', projects))
    elif rest.startswith('processes/') and isinstance(data, dict):
        data['project'] = ref(discovery.project_by_name(data.get('cwd') or '', '', projects))
    elif rest == 'processes' and isinstance(data, dict):
        for r in (data.get('processes') or []) + (data.get('apps') or []):
            r['project'] = ref(discovery.project_by_name(r.get('cwd') or '', '', projects))
    return json.dumps(data).encode()


@api_view(['GET'])
def system(request):
    return Response(monitor.snapshot('system'))


@api_view(['GET'])
def history(request):
    points = monitor.snapshot('history')
    since = float(request.query_params.get('since', 0) or 0)
    return Response([p for p in points if p['t'] > since])


PROC_SORTS = ('cpu', 'rss', 'pid', 'name', 'user', 'threads', 'cpu_time', 'started', 'count')
# Sorted A to Z (or lowest first) unless asked otherwise; the rest heaviest first.
PROC_ASCENDING = ('pid', 'name', 'user')


def _proc_key(sort: str):
    if sort in ('name', 'user'):
        return lambda r: (r.get(sort) or '').lower()
    return lambda r: r.get(sort) or 0


@api_view(['GET'])
def processes(request):
    """The machine's processes, as htop shows them: a flat list, a tree by parent, or one row per program.

    ?view=list|tree|apps  ?sort=<column>&order=asc|desc  ?q=<name, command, user or pid>  ?name=<exact program>
    ?kernel=1 includes Linux kernel threads  ?limit=<rows> (list and apps)
    """
    params = request.query_params
    view = params.get('view', 'list')
    if view not in ('list', 'tree', 'apps'):
        view = 'list'
    sort = params.get('sort', 'cpu')
    if sort not in PROC_SORTS or (sort == 'count' and view != 'apps'):
        sort = 'cpu'
    desc = params.get('order', 'asc' if sort in PROC_ASCENDING else 'desc') != 'asc'
    try:
        limit = max(1, min(int(params.get('limit', 100)), 1000))
    except ValueError:
        limit = 100

    rows = monitor.snapshot('processes')
    if params.get('kernel') != '1':
        rows = [r for r in rows if not r.get('kernel')]
    q = params.get('q', '').strip().lower()
    name = params.get('name')

    def matches(r):
        if name is not None and r['name'] != name:
            return False
        return not q or q in r['name'].lower() or q in r['cmdline'].lower() or q in (r['user'] or '').lower() or q == str(r['pid'])

    projects = list(Project.objects.exclude(path=''))
    by_cwd: dict[str, dict | None] = {}

    def project(cwd: str):
        if cwd not in by_cwd:
            p = discovery.project_for_path(cwd, projects)
            by_cwd[cwd] = {'id': p.id, 'name': p.name} if p else None
        return by_cwd[cwd]

    matched = [r for r in rows if matches(r)]
    if view == 'apps':
        return Response({'view': 'apps', 'sort': sort, 'total': len(matched), 'apps': _proc_apps(matched, sort, desc, limit, project)})
    if view == 'tree':
        return Response({'view': 'tree', 'sort': sort, 'total': len(matched), 'processes': _proc_tree(rows, matched, sort, desc, project)})
    matched.sort(key=_proc_key(sort), reverse=desc)
    out = [{**r, 'project': project(r['cwd'])} for r in matched[:limit]]
    return Response({'view': 'list', 'sort': sort, 'total': len(matched), 'processes': out})


def _proc_apps(rows: list[dict], sort: str, desc: bool, limit: int, project) -> list[dict]:
    """One row per program (by process name), with its processes added up. Shared memory is counted once per process,
    so a program of many processes (a browser) reads a little heavier than it is."""
    groups: dict[str, dict] = {}
    for r in rows:
        g = groups.get(r['name'])
        if g is None:
            g = groups[r['name']] = {'name': r['name'], 'count': 0, 'cpu': 0.0, 'rss': 0, 'mem_percent': 0.0, 'threads': 0,
                                     'cpu_time': 0.0, 'started': r['started'], 'users': set(), 'top': r}
        g['count'] += 1
        g['cpu'] += r['cpu']
        g['rss'] += r['rss']
        g['mem_percent'] += r['mem_percent']
        g['threads'] += r['threads']
        g['cpu_time'] += r.get('cpu_time') or 0
        g['started'] = min(g['started'], r['started'])
        if r['user']:
            g['users'].add(r['user'])
        if (r['cpu'], r['rss']) > (g['top']['cpu'], g['top']['rss']):
            g['top'] = r
    out = []
    for g in groups.values():
        top = g.pop('top')
        out.append({**g, 'cpu': round(g['cpu'], 1), 'mem_percent': round(g['mem_percent'], 2), 'cpu_time': round(g['cpu_time'], 2),
                    'users': sorted(g['users']), 'pid': top['pid'], 'cmdline': top['cmdline'], 'project': project(top['cwd'])})
    key = _proc_key(sort if sort in ('cpu', 'rss', 'name', 'count', 'threads', 'cpu_time', 'started') else 'cpu')
    out.sort(key=key, reverse=desc)
    return out[:limit]


def _proc_tree(rows: list[dict], matched: list[dict], sort: str, desc: bool, project) -> list[dict]:
    """Processes under their parents, depth first. A filter keeps what matches and the parents leading to it.
    Siblings are ordered by the sort; by CPU or memory, a branch weighs what its whole subtree weighs."""
    by_pid = {r['pid']: r for r in rows}
    keep = {r['pid'] for r in matched}
    if len(keep) < len(by_pid):
        for pid in list(keep):
            ppid = by_pid[pid]['ppid']
            while ppid in by_pid and ppid not in keep and ppid != pid:
                keep.add(ppid)
                ppid = by_pid[ppid]['ppid']
    match = {r['pid'] for r in matched}
    kids: dict[int | None, list[int]] = {}
    for pid in keep:
        ppid = by_pid[pid]['ppid']
        kids.setdefault(ppid if ppid in keep and ppid != pid else None, []).append(pid)

    totals: dict[int, tuple[float, int]] = {}

    def total(pid: int) -> tuple[float, int]:
        # Iterative, so a deep tree can't overflow the stack.
        stack = [(pid, False)]
        while stack:
            at, done = stack.pop()
            if at in totals:
                continue
            if not done:
                stack.append((at, True))
                stack.extend((c, False) for c in kids.get(at, ()) if c not in totals)
            else:
                cpu, rss = by_pid[at]['cpu'], by_pid[at]['rss']
                for c in kids.get(at, ()):
                    cpu, rss = cpu + totals[c][0], rss + totals[c][1]
                totals[at] = (cpu, rss)
        return totals[pid]

    own = _proc_key(sort)

    def order(pids):
        if sort in ('cpu', 'rss'):
            i = 0 if sort == 'cpu' else 1
            return sorted(pids, key=lambda p: total(p)[i], reverse=desc)
        return sorted(pids, key=lambda p: own(by_pid[p]), reverse=desc)

    out = []
    stack = [(pid, 0) for pid in reversed(order(kids.get(None, [])))]
    while stack:
        pid, depth = stack.pop()
        r = by_pid[pid]
        children = kids.get(pid, [])
        cpu, rss = total(pid)
        out.append({**r, 'cmdline': r['cmdline'][:240], 'depth': depth, 'children': len(children), 'match': pid in match,
                    'tree_cpu': round(cpu, 1), 'tree_rss': rss, 'project': project(r['cwd'])})
        stack.extend((c, depth + 1) for c in reversed(order(children)))
    return out


@api_view(['GET'])
def process(request, pid: int):
    """One process up close: its row, what the list leaves out, and its last few minutes of CPU and memory."""
    row = next((r for r in monitor.snapshot('processes') if r['pid'] == pid), None)
    if row is None:
        return Response({'detail': 'No such process'}, status=404)
    try:
        detail = monitor.process_detail(pid)
    except psutil.NoSuchProcess:
        return Response({'detail': 'No such process'}, status=404)
    except psutil.Error:
        detail = {}
    p = discovery.project_for_path(row['cwd'], list(Project.objects.exclude(path='')))
    history = [{'t': t, 'cpu': cpu, 'rss': rss} for t, cpu, rss in monitor.process_history(pid)]
    return Response({**row, **detail, 'project': {'id': p.id, 'name': p.name} if p else None, 'history': history})


@api_view(['POST'])
def kill(request, pid: int):
    force = bool(request.data.get('force'))
    try:
        monitor.kill_process(pid, force=force)
    except ProcessLookupError:
        return Response({'detail': 'No such process'}, status=404)
    except PermissionError as exc:
        return Response({'detail': str(exc) or 'Permission denied'}, status=403)
    return Response({'ok': True, 'signal': 'SIGKILL' if force else 'SIGTERM'})


@api_view(['GET'])
def ports(request):
    projects = list(Project.objects.exclude(path=''))
    out = []
    for r in monitor.snapshot('ports'):
        p = discovery.project_for_path(r['cwd'], projects)
        out.append({**r, 'project': {'id': p.id, 'name': p.name} if p else None})
    return Response(out)


@api_view(['GET'])
def security_audit(request):
    """This machine's security audit (core/security.py): findings, worst first, each with what to do about it."""
    return Response(security.audit(fresh=request.query_params.get('fresh') == '1'))


@api_view(['GET'])
def usage_check_view(request):
    """Where a day's tokens come from (core/daily.py check): `?day=YYYY-MM-DD&tz=`."""
    q = request.query_params
    return Response(daily.check(q.get('day', ''), tz=q.get('tz', '')))


@api_view(['GET', 'POST'])
def usage_recap_view(request):
    """What was done on each project over some days (core/recap.py). GET `?from=&to=`: the summaries kept for those
    days. POST {project, from, to, tz}: Claude writes the project's (again); slow, up to a few minutes."""
    if request.method == 'GET':
        q = request.query_params
        return Response({'recaps': recap.saved(q.get('from', ''), q.get('to', ''))})
    d = request.data
    project, start, end = str(d.get('project') or ''), str(d.get('from') or ''), str(d.get('to') or '')
    if not project or not start or not end:
        return Response({'detail': 'Which project, and which days?'}, status=400)
    try:
        return Response(recap.write(project, start, end, tz=str(d.get('tz') or '')))
    except ValueError as exc:
        return Response({'detail': str(exc)}, status=400)
    except RuntimeError as exc:
        return Response({'detail': f"Claude couldn't write it: {str(exc)[:400]}"}, status=502)


@api_view(['GET'])
def usage_recap_material(request):
    """What this machine's agents were told and did on a project over some days, for the Marumado that writes its
    summary: `?project=&from=&to=&tz=`."""
    q = request.query_params
    try:
        return Response(recap.material(q.get('project', ''), q.get('from', ''), q.get('to', ''), tz=q.get('tz', ''), include_machines=False))
    except ValueError as exc:
        return Response({'detail': str(exc)}, status=400)


@api_view(['GET'])
def usage_view(request):
    """Tokens every agent used, by day (in the time zone `?tz=`), source, project and model (core/daily.py), kept in ~/.agents where they run.
    `?machines=0`: only this machine's own sources."""
    q = request.query_params
    return Response(daily.report(include_machines=q.get('machines') != '0', tz=q.get('tz', ''), fresh=q.get('fresh') == '1'))


@api_view(['GET', 'POST'])
def security_alerts(request):
    """What the security watch saw happen (core/watch.py), newest first. POST {action: read|dismiss, ids?}: mark
    those alerts, or every open one without ids. `?all=1` lists the dismissed ones too."""
    if request.method == 'POST':
        ids = request.data.get('ids')
        if ids is not None and (not isinstance(ids, list) or not all(isinstance(i, int) for i in ids)):
            return Response({'detail': 'ids must be a list of numbers'}, status=400)
        try:
            watch.mark(str(request.data.get('action') or ''), ids)
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=400)
    return Response(watch.listing(include_dismissed=request.query_params.get('all') == '1'))


@api_view(['POST', 'DELETE'])
def security_accept(request):
    """Accept a finding's risk (it stays listed, set apart, and stops counting), or take that back."""
    fid = str(request.data.get('id') or request.query_params.get('id') or '')
    if not fid:
        return Response({'detail': 'Which finding?'}, status=400)
    if request.method == 'DELETE':
        security.unaccept(fid)
    else:
        security.accept(fid, str(request.data.get('note') or ''))
    return Response(security.audit())


RHYTHM_BODY = 2 * 1024 * 1024  # a day of samples, buffered by the desktop app, is well under this


def _small_body(request, limit: int) -> bool:
    """The request says how long its body is, and it is no longer than `limit` (checked before it is read)."""
    try:
        return 0 <= int(request.META.get('CONTENT_LENGTH') or -1) <= limit
    except ValueError:
        return False


@api_view(['POST'])
def rhythm_samples(request):
    """From the desktop app: {samples: [{t, state, app, title, cwd, mic, titles}]} (core/rhythm.py). Titles are
    matched, never kept. Refused while rhythm is off."""
    if not _small_body(request, RHYTHM_BODY):
        return Response({'detail': 'Send at most 2 MB of samples at a time, with a Content-Length.'}, status=413)
    if not rhythm.enabled():
        return Response({'detail': 'Rhythm is off.'}, status=409)
    data = request.data if isinstance(request.data, dict) else {}
    try:
        return Response({'kept': rhythm.ingest(data.get('samples'))})
    except ValueError as exc:
        return Response({'detail': str(exc)}, status=400)


@api_view(['GET', 'PUT'])
def rhythm_settings(request):
    """GET: whether rhythm is on, its settings, the labels added before, the last sample. PUT {enabled?, music?, late_hour?,
    break_minutes?, idle_minutes?}."""
    if request.method == 'PUT':
        if not _small_body(request, 64 * 1024):
            return Response({'detail': 'Too large.'}, status=413)
        try:
            rhythm.save_settings(request.data)
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=400)
    return Response(rhythm.status())


@api_view(['GET'])
def rhythm_day(request):
    """A day (`?date=YYYY-MM-DD`, by default the one now belongs to) in the time zone `?tz=`."""
    try:
        return Response(rhythm.day(request.query_params.get('date', ''), request.query_params.get('tz', '')))
    except ValueError:
        return Response({'detail': 'Dates are YYYY-MM-DD.'}, status=400)


@api_view(['GET', 'DELETE'])
def rhythm_music(request):
    """GET: what you listened to over the last `?days=` days (7 by default, 366 at most), in the time zone `?tz=`;
    narrowed by `?source=`, `?artist=`, `?day=YYYY-MM-DD`, `?hours=22,23,0` and `?week=weekdays|weekends`.
    DELETE: forget what you listened to: every track, artist and source rhythm kept (core/rhythm.py)."""
    if request.method == 'GET':
        q = request.query_params
        try:
            n = int(q.get('days', '7'))
            hours = [int(h) for h in q.get('hours', '').split(',') if h.strip()]
        except ValueError:
            return Response({'detail': 'days and hours are numbers.'}, status=400)
        try:
            return Response(rhythm.listening(n, q.get('tz', ''), source=q.get('source', '')[:200], artist=q.get('artist', '')[:500],
                                             day=q.get('day', ''), hours=hours, week=q.get('week', '')))
        except ValueError as e:
            return Response({'detail': str(e)}, status=400)
    return Response({'forgotten': rhythm.forget_music()})


@api_view(['GET'])
def rhythm_today(request):
    """The top bar's dial: minutes at the PC so far today, per hour, in the time zone `?tz=` (core/rhythm.py)."""
    rhythm.remember_zone(request.query_params.get('tz', ''))
    return Response(rhythm.today(request.query_params.get('tz', '')))


@api_view(['GET'])
def rhythm_weeks(request):
    """The last `?weeks=` weeks (8 by default, 52 at most), a row per day, in the time zone `?tz=`."""
    try:
        n = int(request.query_params.get('weeks', '8'))
    except ValueError:
        return Response({'detail': 'weeks is a number.'}, status=400)
    return Response(rhythm.weeks(n, request.query_params.get('tz', '')))


def _stats(request, read):
    try:
        n = int(request.query_params.get('days', '30'))
    except ValueError:
        return Response({'detail': 'days is a number.'}, status=400)
    tz = request.query_params.get('tz', '')
    rhythm.remember_zone(tz)
    return Response(read(n, tz))


@api_view(['GET'])
def rhythm_stats_view(request):
    """What the order of your minutes says over the last `?days=` days (30 by default, 0 for all kept), in the time
    zone `?tz=` (core/rhythm_stats.py)."""
    return _stats(request, rhythm_stats.report)


@api_view(['GET'])
def rhythm_stats_usage(request):
    """The agents' tokens and cost over the same days, against your time at the PC. Apart, as it reads the ledgers."""
    return _stats(request, rhythm_stats.spending)


@api_view(['GET', 'PUT'])
def rhythm_rules(request):
    """GET: the rules that name what the PC was doing. PUT {rules: [...]}, or {rules: null} for the defaults."""
    if request.method == 'PUT':
        if not _small_body(request, 256 * 1024):
            return Response({'detail': 'Too large.'}, status=413)
        data = request.data if isinstance(request.data, dict) else {}
        try:
            rhythm.save_rules(data.get('rules'))
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=400)
    return Response({'rules': rhythm.rules(), 'categories': rhythm.CATEGORIES})


@api_view(['POST'])
def rhythm_edits(request):
    """{kind: remove|add|relabel, start, end (epoch ms), label?, category?, project?, call?}: correct a span."""
    if not _small_body(request, 64 * 1024):
        return Response({'detail': 'Too large.'}, status=413)
    try:
        return Response(rhythm.edit_row(rhythm.add_edit(request.data)), status=201)
    except ValueError as exc:
        return Response({'detail': str(exc)}, status=400)


@api_view(['DELETE'])
def rhythm_edit(request, pk: int):
    """Take an edit back: what was sensed under it shows again."""
    deleted, _ = RhythmEdit.objects.filter(pk=pk).delete()
    return HttpResponse(status=204 if deleted else 404)


@api_view(['GET', 'PUT', 'DELETE'])
def weather_view(request):
    """The weather in the top bar (core/weather.py). GET: the place chosen and its weather. PUT {name, region, country,
    latitude, longitude, unit} (a place from search), or only {unit}: keep it. DELETE: no weather."""
    if request.method == 'PUT':
        try:
            weather.choose(request.data)
        except (TypeError, ValueError) as exc:
            return Response({'detail': str(exc)}, status=400)
    elif request.method == 'DELETE':
        weather.forget()
    return Response(weather.now())


@api_view(['GET'])
def weather_search(request):
    """Places named like `?q=`, to pick the weather's."""
    try:
        return Response({'places': weather.search(request.query_params.get('q', ''))})
    except httpx.HTTPError as exc:
        return Response({'detail': f"Couldn't reach Open-Meteo: {exc}"}, status=502)


@api_view(['GET'])
def docker(request):
    data = monitor.snapshot('docker')
    projects = list(Project.objects.exclude(path=''))
    containers = []
    for c in data['containers']:
        p = discovery.project_for_path(c['working_dir'], projects)
        containers.append({**c, 'project': {'id': p.id, 'name': p.name} if p else None})
    return Response({**data, 'containers': containers})


@api_view(['POST'])
def docker_action(request, cid: str, verb: str):
    if verb not in ('start', 'stop', 'restart'):
        return Response({'detail': 'Unknown action'}, status=400)
    try:
        container = monitor.docker_client().containers.get(cid)
        getattr(container, verb)()
    except Exception as exc:
        return Response({'detail': str(exc)[:300]}, status=502)
    monitor.refresh_docker()
    return Response({'ok': True})


@api_view(['GET'])
def docker_logs(request, cid: str):
    tail = min(int(request.query_params.get('tail', 200)), 2000)
    try:
        container = monitor.docker_client().containers.get(cid)
        logs = container.logs(tail=tail, timestamps=True).decode(errors='replace')
    except Exception as exc:
        return Response({'detail': str(exc)[:300]}, status=502)
    return Response({'logs': logs})


@api_view(['GET'])
def overview_view(request):
    """This machine at a glance, for the home view (which reads every machine's)."""
    return Response(overview.digest())


def _roots_payload() -> dict:
    paths = list(Project.objects.filter(hidden=False).exclude(path='').values_list('path', flat=True))
    rows = []
    defaults = herdr.folder_sources()
    for r in discovery.roots():
        folder = Path(r['path'])
        rows.append({
            **r,
            'agent_source': defaults.get(r['path']),
            'found': folder.is_dir(),
            'projects': sum(discovery.under(p, r['path']) and p != r['path'] for p in paths),
        })
    return {'roots': rows, 'visible': discovery.visible_dirs()}


def _unseen_folder(path: str) -> str:
    """Why a folder can't be added: it doesn't exist, or Docker doesn't share it with Marumado."""
    if not Path('/.dockerenv').exists():
        return 'There is no folder at that path.'
    visible = discovery.visible_dirs()
    if any(discovery.under(path, d) for d in visible):
        return 'There is no folder at that path.'
    shared = f"Marumado runs in Docker and only sees {', '.join(visible)}. " if visible else 'Marumado runs in Docker and sees no folders of this machine. '
    return (f'{shared}If {path} exists, add it (or a parent) to MARUMADO_MOUNTS in .env, then run make up. '
            'Leave MARUMADO_MOUNTS empty to share your whole home folder.')


@api_view(['GET', 'POST'])
def roots(request):
    if request.method == 'GET':
        return Response(_roots_payload())
    raw = str(request.data.get('path', '')).strip()
    if not raw:
        return Response({'detail': 'Enter a folder path.'}, status=400)
    path = discovery.normalize(raw)
    if not os.path.isabs(path):
        return Response({'detail': 'Use a full path, starting with / (or ~).'}, status=400)
    if any(r['path'] == path for r in discovery.roots()):
        return Response({'detail': 'That folder is already scanned.'}, status=400)
    if not Path(path).is_dir():
        return Response({'detail': _unseen_folder(path)}, status=400)
    ScanRoot.objects.create(path=path)
    scan = discovery.scan()
    return Response({**_roots_payload(), 'scan': scan}, status=201)


@api_view(['POST'])
def root_source(request):
    """{path, agent_source}: where the agents of every project in a scan folder start by default (null: no default)."""
    path, source = request.data.get('path'), request.data.get('agent_source')
    if not any(r['path'] == path for r in discovery.roots()):
        return Response({'detail': 'That folder isn\'t scanned.'}, status=400)
    if source is not None:
        if not isinstance(source, int) or isinstance(source, bool):
            return Response({'detail': 'Not an agent source.'}, status=400)
        try:
            herdr.get_source(source)
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=400)
    herdr.set_folder_source(path, source)
    return Response(_roots_payload())


@api_view(['DELETE'])
def root_detail(request, pk: int):
    deleted, _ = ScanRoot.objects.filter(pk=pk).delete()
    if not deleted:
        return Response({'detail': 'No such folder (folders from .env are removed there).'}, status=404)
    scan = discovery.scan()
    return Response({**_roots_payload(), 'scan': scan})


@api_view(['GET', 'POST'])
def open_folder(request):
    """GET: can folders be opened here? POST: open a project or scan folder in the file manager."""
    reason = opener.unavailable_reason()
    if request.method == 'GET':
        return Response({'available': not reason, 'reason': reason, 'url': opener.url_template()})
    if reason:
        return Response({'detail': reason}, status=409)
    path = discovery.normalize(str(request.data.get('path', '')))
    known = {r['path'] for r in discovery.roots()} | set(Project.objects.exclude(path='').values_list('path', flat=True))
    if path not in known:
        return Response({'detail': 'Only project and scan folders can be opened.'}, status=404)
    if not Path(path).is_dir():
        return Response({'detail': "That folder doesn't exist any more."}, status=404)
    opener.open_folder(path)
    return Response(status=status.HTTP_204_NO_CONTENT)


@api_view(['GET'])
def file_list(request):
    """The entries of a folder inside a project or scan folder."""
    try:
        return Response(files.listing(request.query_params.get('path', '')))
    except files.Refused as exc:
        return Response({'detail': str(exc)}, status=404)


@api_view(['GET'])
def file_read(request):
    """A text file inside a project or scan folder (the first megabyte), read-only."""
    try:
        return Response(files.read(request.query_params.get('path', '')))
    except files.Refused as exc:
        return Response({'detail': str(exc)}, status=404)


@api_view(['GET'])
def agents(request):
    """Every agent, with the project it works in. `?machines=0`: only this machine's own (what other Marumados ask)."""
    data = herdr.agents(include_machines=request.query_params.get('machines') != '0')
    projects = _projects_of(data['agents'])
    for a in data['agents']:
        p = projects.get(id(a))
        a['project'] = {'id': p.id, 'name': p.name} if p else None
    characters.give(data, {key: p.id for key, p in projects.items()})
    # The plans' steps waiting for each agent, next first; `asking`: its turn has come, it waits for the owner's go.
    queued = plans.queued_for_agents()
    for a in data['agents']:
        a['queued'] = [_queued_row(t) for t in queued.get((a.get('source', herdr.ENV), a['pane_id']), [])]
    return Response(data)


def _queued_row(t: Task) -> dict:
    return {'id': t.id, 'title': t.title, 'plan': t.plan_id, 'asking': t.asking, 'start_at': t.start_at.isoformat() if t.start_at else None}


def _projects_of(listed: list[dict]) -> dict[int, Project]:
    """The project each agent works in, by id() of its entry."""
    projects = list(Project.objects.filter(kind=Project.KIND_PROJECT, hidden=False))
    folders = {s.id: s for s in herdr.sources(include_machines=False) if s.folders}
    out = {}
    for a in listed:
        # In a VM, a project's folder may have another path: its path here is the one to compare.
        src = folders.get(a.get('source', herdr.ENV))
        if p := discovery.project_anywhere(herdr.folder_here(a['cwd'], src) if src else a['cwd'], projects):
            out[id(a)] = p
    return out


@api_view(['PATCH'])
def agent_character(request, pane_id: str):
    """{name?, look?, source}: rename an agent, or change what it is drawn as (core/characters.py). An empty name goes back to
    the look's own. Its project remembers it."""
    try:
        changed = characters.change(_agent_source(request).id, pane_id, request.data.get('name'), request.data.get('look'))
    except LookupError as exc:
        return Response({'detail': str(exc)}, status=404)
    except ValueError as exc:
        return Response({'detail': str(exc)}, status=400)
    return Response(characters.shown(changed))


@api_view(['POST'])
def agent_queue(request, pane_id: str):
    """{prompt, title?, ask?, start_at?, source}: queue a step on an open agent, to start once it is free and what was
    queued before it is finished; `ask`: wait for the owner's go first; `start_at` (ISO, with its offset): not before
    then, empty for as soon as it can (core/plans.py queue_for)."""
    refused = _control_only('Giving tasks to agents')
    if refused:
        return refused
    try:
        source = _agent_source(request)
    except ValueError as exc:
        return Response({'detail': str(exc)}, status=400)
    # Only its own source is asked: listing every source and machine made queueing slow.
    agent = next((a for a in herdr.agents(only=source)['agents'] if a.get('source', herdr.ENV) == source.id and a['pane_id'] == pane_id), None)
    if agent is None or agent.get('kind') == 'terminal':
        return Response({'detail': 'No such agent open.'}, status=404)
    made = TaskSerializer(data={'title': request.data.get('title', ''), 'prompt': request.data.get('prompt', ''),
                                'start_at': request.data.get('start_at') or None})
    made.is_valid(raise_exception=True)
    step = plans.queue_for(source.id, pane_id, agent, _projects_of([agent]).get(id(agent)), made.validated_data['title'],
                           made.validated_data.get('prompt', ''), ask=bool(request.data.get('ask')),
                           start_at=made.validated_data.get('start_at'))
    # A free agent starts on it now; one at work or waiting on you can't yet, and the monitor starts it when it can.
    if agent.get('status') in plans.FREE:
        plans.advance()
        step.refresh_from_db()
    # Its queue as it now stands, so the page shows the step without waiting for the next listing of the agents.
    queued = plans.queued_for_agents().get((source.id, pane_id), [])
    return Response({**TaskSerializer(step).data,
                     'queued': [_queued_row(t) for t in queued]},
                    status=201)


class AgentSourceViewSet(viewsets.ModelViewSet):
    """The places Herdr runs that were added in the app (the one set in .env is listed by GET /agents)."""

    serializer_class = AgentSourceSerializer
    queryset = AgentSource.objects.all()

    def perform_create(self, serializer):
        serializer.save()
        herdr.forget_failures()

    def perform_update(self, serializer):
        serializer.save()
        herdr.forget_failures()

    def perform_destroy(self, instance):
        Project.objects.filter(agent_source=instance.id).update(agent_source=None)
        herdr.forget_folder_source(instance.id)
        instance.delete()


def _agent_source(request) -> herdr.Source:
    """The `source` the agent lives in (query string, or the body of a POST). Raises ValueError for an unknown one."""
    given = request.query_params.get('source')
    if given is None and isinstance(request.data, dict):
        given = request.data.get('source')
    return herdr.get_source(given)


@api_view(['GET', 'PATCH'])
def agent_env_source(request):
    """The .env agent source's settings that live in the database: {folders: [{here, there}, …]}."""
    if request.method == 'PATCH':
        try:
            herdr.set_env_folders(herdr.clean_folders(request.data.get('folders')))
        except ValueError as exc:
            return Response({'folders': [str(exc)]}, status=400)
    return Response({'folders': herdr.env_folders()})


@api_view(['POST'])
def agent_terminal(request):
    """Open a shell in a new Herdr tab, beside pane `near` or in `workspace` if given (MARUMADO_HERDR_TERMINAL=control only)."""
    if herdr.terminal_mode() != 'control':
        return Response({'detail': 'Opening terminals is turned off (MARUMADO_HERDR_TERMINAL).'}, status=403)
    near, workspace = request.data.get('near') or '', request.data.get('workspace') or ''
    if not isinstance(near, str) or not isinstance(workspace, str):
        return Response({'detail': 'near is a pane id, workspace a workspace id.'}, status=400)
    try:
        source = _agent_source(request)
        return Response({**herdr.new_terminal(near, source, workspace), 'source': source.id}, status=status.HTTP_201_CREATED)
    except ValueError as exc:
        return Response({'detail': str(exc)}, status=400)
    except (RuntimeError, KeyError) as exc:
        return Response({'detail': str(exc)}, status=502)


def _control_only(what: str) -> Response | None:
    if herdr.terminal_mode() != 'control':
        return Response({'detail': f'{what} is turned off (MARUMADO_HERDR_TERMINAL).'}, status=403)
    return None


@api_view(['POST'])
def agent_workspace(request):
    """{cwd, label[, branch | workspace]}: a new Herdr workspace with a shell, for a task (asked by the Marumado that
    shows this machine). With `branch`, a new git worktree of the repository at `cwd` on that branch, for a plan's
    step. With `workspace`, a new tab in that open workspace instead, for an agent started there."""
    refused = _control_only('Starting agents')
    if refused:
        return refused
    cwd, label, branch = request.data.get('cwd') or '', request.data.get('label') or '', request.data.get('branch') or ''
    workspace = request.data.get('workspace') or ''
    if not all(isinstance(v, str) for v in (cwd, label, branch, workspace)):
        return Response({'detail': 'cwd, label, branch and workspace are text.'}, status=400)
    try:
        if workspace:
            return Response({**herdr.open_tab(workspace, cwd, label, _agent_source(request)), 'tab': True}, status=status.HTTP_201_CREATED)
        if branch:
            if not cwd or not herdr.BRANCH.match(branch):
                return Response({'detail': 'A worktree needs the repository folder and a plain branch name.'}, status=400)
            return Response({**herdr.open_worktree(cwd, branch, label, _agent_source(request)), 'worktree': True}, status=status.HTTP_201_CREATED)
        return Response(herdr.open_workspace(cwd, label, _agent_source(request)), status=status.HTTP_201_CREATED)
    except ValueError as exc:
        return Response({'detail': str(exc)}, status=400)
    except (RuntimeError, KeyError) as exc:
        return Response({'detail': str(exc)}, status=502)


@api_view(['POST'])
def agent_workspaces(request):
    """{source, label, project | cwd}: a new Herdr workspace with a shell, in the project's folder there (or `cwd`, as
    that source sees it; neither: Herdr's default folder). Answers {workspace_id, pane_id, cwd, source}."""
    refused = _control_only('Opening workspaces')
    if refused:
        return refused
    label, project_id, cwd = request.data.get('label') or '', request.data.get('project'), request.data.get('cwd') or ''
    if not isinstance(label, str) or not isinstance(cwd, str) or project_id is not None and not isinstance(project_id, int):
        return Response({'detail': 'Send a label, and a project id or a folder.'}, status=400)
    try:
        source = _agent_source(request)
        if project_id is not None:
            project = Project.objects.filter(pk=project_id, kind=Project.KIND_PROJECT).first()
            if project is None:
                return Response({'detail': 'No such project.'}, status=400)
            cwd = tasks.folder_for(project, source.id)
            if not cwd:
                return Response({'detail': f'{project.name} has no folder {source.where()}.'}, status=400)
            label = label or project.name
        made = herdr.create_workspace(label, cwd, source)
        if cwd and made['cwd'] and made['cwd'].rstrip('/') != cwd.rstrip('/'):
            # Herdr opens a folder it can't find in its home folder, without a word.
            try:
                herdr.close_workspace(made['workspace_id'], source=source)
            except (RuntimeError, ValueError):
                pass
            return Response({'detail': f"{cwd} isn't there for Herdr {source.where()}. If it is there under another path, add that folder in Agents → Sources."}, status=400)
        return Response({**made, 'source': source.id}, status=status.HTTP_201_CREATED)
    except ValueError as exc:
        return Response({'detail': str(exc)}, status=400)
    except (RuntimeError, KeyError) as exc:
        return Response({'detail': str(exc)}, status=502)


@api_view(['POST'])
def agent_workspace_close(request, workspace_id: str):
    """{source, group}: close a Herdr workspace and everything in it. `group`: with its git worktrees' workspaces;
    without it, a workspace that has some answers 409 {group: true}."""
    refused = _control_only('Closing workspaces')
    if refused:
        return refused
    group = request.data.get('group') is True
    try:
        herdr.close_workspace(workspace_id, group, _agent_source(request))
    except herdr.GroupClose as exc:
        return Response({'detail': str(exc), 'group': True}, status=409)
    except ValueError as exc:
        return Response({'detail': str(exc)}, status=400)
    except RuntimeError as exc:
        return Response({'detail': str(exc)}, status=502)
    return Response(status=status.HTTP_204_NO_CONTENT)


@api_view(['POST'])
def agent_start(request):
    """{project, kind, source[, workspace]}: a new `kind` agent in the project's folder in that source (no project:
    Herdr's default folder), in a new workspace or a new tab of `workspace`. Answers {pane_id, source, cwd, name} once
    it is open; the agent keeps starting there."""
    refused = _control_only('Starting agents')
    if refused:
        return refused
    project_id, kind, workspace = request.data.get('project'), request.data.get('kind') or '', request.data.get('workspace') or ''
    if project_id is not None and not isinstance(project_id, int) or not isinstance(kind, str) or not isinstance(workspace, str):
        return Response({'detail': 'Send the project id and the kind of agent.'}, status=400)
    project = None
    if project_id is not None:
        project = Project.objects.filter(pk=project_id, kind=Project.KIND_PROJECT).first()
        if project is None:
            return Response({'detail': 'No such project.'}, status=400)
    try:
        source = _agent_source(request)
        cwd = tasks.folder_for(project, source.id)
        if project and not cwd:
            return Response({'detail': f'{project.name} has no folder {source.where()}.'}, status=400)
        started = herdr.start_agent(kind, cwd, project.name if project else '', source, workspace)
        return Response({**started, 'source': source.id}, status=status.HTTP_201_CREATED)
    except ValueError as exc:
        return Response({'detail': str(exc)}, status=400)
    except (RuntimeError, KeyError) as exc:
        return Response({'detail': str(exc)}, status=502)


@api_view(['POST'])
def agent_launch(request, pane_id: str):
    """{name, kind}: start an agent in that pane's shell. `ready`: it takes input already."""
    refused = _control_only('Starting agents')
    if refused:
        return refused
    name, kind = request.data.get('name') or '', request.data.get('kind') or ''
    try:
        return Response({'ready': herdr.launch_agent(str(name), str(kind), pane_id, _agent_source(request))})
    except ValueError as exc:
        return Response({'detail': str(exc)}, status=400)
    except RuntimeError as exc:
        return Response({'detail': str(exc)}, status=502)


@api_view(['POST'])
def agent_task(request, pane_id: str):
    """{text}: give an agent a task and wait for it to start. `blocked`: it is waiting on a question first."""
    refused = _control_only('Giving tasks to agents')
    if refused:
        return refused
    text = request.data.get('text') or ''
    if not isinstance(text, str):
        return Response({'detail': 'text is the task.'}, status=400)
    try:
        return Response({'started': herdr.prompt_task(pane_id, text, _agent_source(request)), 'blocked': False})
    except herdr.Blocked:
        return Response({'started': False, 'blocked': True})
    except ValueError as exc:
        return Response({'detail': str(exc)}, status=400)
    except RuntimeError as exc:
        return Response({'detail': str(exc)}, status=502)


@api_view(['POST'])
def agent_close(request, pane_id: str):
    """Close an agent's or terminal's pane in Herdr (MARUMADO_HERDR_TERMINAL=control only)."""
    if herdr.terminal_mode() != 'control':
        return Response({'detail': 'Closing terminals is turned off (MARUMADO_HERDR_TERMINAL).'}, status=403)
    try:
        herdr.close(pane_id, _agent_source(request))
    except ValueError as exc:
        return Response({'detail': str(exc)}, status=400)
    except (RuntimeError, KeyError) as exc:
        return Response({'detail': str(exc)}, status=502)
    return Response(status=status.HTTP_204_NO_CONTENT)


@api_view(['POST'])
def agent_input(request, pane_id: str):
    """Type a prompt or a few keys into an agent (MARUMADO_HERDR_TERMINAL=control only)."""
    if herdr.terminal_mode() != 'control':
        return Response({'detail': 'Typing into agents is turned off (MARUMADO_HERDR_TERMINAL).'}, status=403)
    keys = request.data.get('keys') or []
    text = request.data.get('text') or ''
    if not isinstance(keys, list) or not all(isinstance(k, str) for k in keys) or not isinstance(text, str):
        return Response({'detail': 'Send text or a list of keys.'}, status=400)
    try:
        herdr.send(pane_id, text, tuple(keys), _agent_source(request))
    except ValueError as exc:
        return Response({'detail': str(exc)}, status=400)
    except RuntimeError as exc:
        return Response({'detail': str(exc)}, status=502)
    return Response(status=status.HTTP_204_NO_CONTENT)


@api_view(['POST'])
def agent_files(request, pane_id: str):
    """A file dropped into the agent's chat, as the body (?name=<its name>), written where the agent runs
    (core/drops.py): {path}, for the message to name."""
    refused = _control_only('Sending files to agents')
    if refused:
        return refused
    try:
        size = int(request.META.get('CONTENT_LENGTH') or 0)
    except ValueError:
        size = 0
    if size > drops.MAX_BYTES:
        return Response({'detail': f'That file is over {drops.MAX_BYTES // (1024 * 1024)} MB.'}, status=413)
    # Read as it comes, not through request.body, which refuses anything over Django's 2.5 MB form limit.
    data = request.stream.read(drops.MAX_BYTES + 1) if size and request.stream else b''
    if not data:
        return Response({'detail': 'That file is empty.'}, status=400)
    try:
        return Response({'path': drops.save(pane_id, _agent_source(request), request.query_params.get('name', ''), data)}, status=201)
    except ValueError as exc:
        return Response({'detail': str(exc)}, status=400)
    except RuntimeError as exc:
        return Response({'detail': str(exc)}, status=502)


@api_view(['GET'])
@permission_classes([AllowAny])
def drop_fetch(request, nonce: str):
    """A dropped file, once, for the host to fetch when Marumado runs in a container beside its Herdr (core/drops.py).
    The unguessable one-time address is the only key: the host's shell has no login."""
    data = drops.take(nonce)
    if data is None:
        return Response({'detail': 'Not found.'}, status=404)
    res = HttpResponse(data, content_type='application/octet-stream')
    res['Cache-Control'] = 'no-store'
    return res


@api_view(['GET'])
def agent_trace(request):
    """A session record of an agent on this machine's own Herdr, for a task on another Marumado (core/tasks.py trace):
    {kind, cwd, title, since (unix seconds, optional), path (found last time), from}."""
    q = request.query_params
    try:
        since = float(q['since']) if q.get('since') else None
        start = max(0, int(q.get('from', 0)))
    except ValueError:
        return Response({'detail': 'since and from are numbers.'}, status=400)
    path = q.get('path', '')
    if path and not transcripts.RECORD.match(path):
        return Response({'detail': 'Not a session record.'}, status=400)
    try:
        return Response(transcripts.trace(herdr.ENV, q.get('kind', ''), q.get('cwd', ''), since, q.get('title', ''), path, start,
                                          any_session=since is None))
    except RuntimeError as exc:
        return Response({'detail': str(exc)}, status=502)


@api_view(['GET'])
def agent_pulse(request):
    """What the agents wrote lately (core/pulse.py), by folder. `?machines=0`: only this machine's own."""
    return Response(pulse.pulse(include_machines=request.query_params.get('machines') != '0'))


@api_view(['GET'])
def agent_output(request, pane_id: str):
    try:
        return Response({'output': herdr.read(pane_id, int(request.query_params.get('lines', 80)), _agent_source(request))})
    except ValueError as exc:
        return Response({'detail': str(exc)}, status=400)
    except RuntimeError as exc:
        return Response({'detail': str(exc)}, status=502)


@api_view(['GET'])
def agent_conversation(request, pane_id: str):
    """What the pane's agent thought, said and did, from its session record, from step `from` on (negative: the last
    -from steps), for the Conversation view (core/conversation.py)."""
    from . import conversation
    try:
        start = int(request.query_params.get('from', 0))
    except ValueError:
        start = 0
    try:
        return Response(conversation.trace(pane_id, _agent_source(request), start))
    except ValueError as exc:
        return Response({'found': False, 'reason': str(exc), 'steps': [], 'total': 0})
    except RuntimeError as exc:
        return Response({'detail': str(exc)}, status=502)


MAX_PIN = 200_000  # characters of a pinned message kept


@api_view(['GET', 'POST', 'DELETE'])
def agent_pins(request):
    """The messages pinned in a session, by its record (?source=&path=): GET lists them, POST {path, step, kind, t,
    text} pins one, DELETE ?path=&step= unpins it."""
    q = request.query_params
    body = request.data if isinstance(request.data, dict) else {}
    try:
        src = _agent_source(request)
    except ValueError as exc:
        return Response({'detail': str(exc)}, status=400)
    path = str(body.get('path', '') if request.method == 'POST' else q.get('path', ''))
    if not transcripts.RECORD.match(path) or '/../' in path:
        return Response({'detail': 'Not a session record.'}, status=400)
    mine = Pin.objects.filter(source=src.id, path=path)
    try:
        if request.method == 'POST':
            step, t = int(body.get('step')), int(body.get('t') or 0)
            if step < 0 or body.get('kind') not in ('you', 'say'):
                raise ValueError
            Pin.objects.update_or_create(source=src.id, path=path, step=step, defaults={'kind': body['kind'], 't': t, 'text': str(body.get('text', ''))[:MAX_PIN]})
        elif request.method == 'DELETE':
            mine.filter(step=int(q.get('step', ''))).delete()
    except (TypeError, ValueError):
        return Response({'detail': 'Not a step of that session.'}, status=400)
    return Response({'pins': list(mine.values('step', 'kind', 't', 'text'))})


@api_view(['GET'])
def agent_image(request, pane_id: str):
    """One image of the pane's session record: ?path=<the record>&id=<offset>.<n> (a step's `images`)."""
    from . import conversation
    q = request.query_params
    try:
        kind, data = conversation.image(pane_id, _agent_source(request), q.get('path', ''), q.get('id', ''))
    except ValueError as exc:
        return Response({'detail': str(exc)}, status=404)
    except RuntimeError as exc:
        return Response({'detail': str(exc)}, status=502)
    res = HttpResponse(data, content_type=kind)
    # A record only grows: an image at an offset never changes.
    res['Cache-Control'] = 'private, max-age=31536000, immutable'
    res['X-Content-Type-Options'] = 'nosniff'
    res['Content-Security-Policy'] = "default-src 'none'"
    return res


@api_view(['GET'])
def agent_commands(request, pane_id: str):
    """The / commands the pane's agent takes, for the chat box to suggest (core/slash.py)."""
    from . import slash
    try:
        return Response(slash.commands(pane_id, _agent_source(request)))
    except ValueError as exc:
        return Response({'detail': str(exc)}, status=404)
    except RuntimeError as exc:
        return Response({'detail': str(exc)}, status=502)


@api_view(['GET'])
def agent_changes(request, pane_id: str):
    from . import changes
    try:
        return Response(changes.read(pane_id, _agent_source(request), request.query_params.get('path')))
    except ValueError as exc:
        return Response({'detail': str(exc)}, status=400)
    except RuntimeError as exc:
        return Response({'detail': str(exc)}, status=502)


@api_view(['GET', 'POST'])
def reminders_view(request):
    """The top bar's reminders (core/reminders.py). GET: all of them and the quick picks. POST {text, due_at} (ISO, with
    its offset) or {text, in_minutes}: a new one."""
    if request.method == 'POST':
        try:
            reminder = reminders.create(request.data)
        except ValueError as exc:
            return Response({'detail': str(exc)}, status=400)
        return Response(reminders.as_dict(reminder), status=201)
    return Response(reminders.listing())


@api_view(['PATCH', 'DELETE'])
def reminder_view(request, pk: int):
    """PATCH {text}, {due_at} or {in_minutes} (put off), {done}. DELETE: forget it."""
    reminder = Reminder.objects.filter(pk=pk).first()
    if not reminder:
        return Response({'detail': 'No such reminder.'}, status=404)
    if request.method == 'DELETE':
        reminder.delete()
        return HttpResponse(status=204)
    try:
        reminders.change(reminder, request.data)
    except ValueError as exc:
        return Response({'detail': str(exc)}, status=400)
    return Response(reminders.as_dict(reminder))


@api_view(['PUT'])
def reminder_presets(request):
    """PUT {presets: [minutes…]}: the quick picks."""
    try:
        kept = reminders.set_presets(request.data.get('presets') if isinstance(request.data, dict) else None)
    except ValueError as exc:
        return Response({'detail': str(exc)}, status=400)
    return Response({'presets': kept})
