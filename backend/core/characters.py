"""Who each agent is: a character from the kitchen (a ramen bowl, a V60, a pepper mill…) with a name, kept by the project
it works in, so the agent you open there tomorrow is the one you knew today.

A project has a crew. An agent opened in it takes the first of the crew that is free; a second one, open beside it, takes
the next, and a new character joins when all are busy. An agent keeps its character for as long as it runs, wherever it
moves. Outside every project, the folder stands in for it."""

import logging
import threading
from collections import Counter

from django.db import DatabaseError, transaction

from .models import Character

log = logging.getLogger(__name__)

# Every look, with the name it comes with, in the order they are handed out: what cooks and is served first, tools last.
# Their drawings are in frontend/src/components/kitchen.tsx, by the same keys.
LOOKS = {
    'ramen': 'Ramon', 'donburi': 'Donna', 'steamer': 'Basil', 'teapot': 'Tetsu', 'bento': 'Benny', 'v60': 'Kona',
    'sushi': 'Suzu', 'casserole': 'Odette', 'matcha': 'Uji', 'pan': 'Sunny', 'sake': 'Saké', 'soup': 'Miso',
    'hotpot': 'Nabe', 'soba': 'Zaru', 'cup': 'Yuno', 'soy': 'Shoyu', 'mortar': 'Suri', 'mill': 'Pim', 'board': 'Plank',
    'knife': 'Santo', 'whisk': 'Chasen', 'grater': 'Parma', 'ladle': 'Lotta', 'fork': 'Tine',
}
MAX_NAME = 40

# Every page open polls the agents: one listing at a time hands out characters.
_lock = threading.Lock()


def give(listing: dict, project_ids: dict[int, int]) -> None:
    """Put its `character` ({look, name}) on every agent of a herdr.agents() listing; `project_ids`: its project's id,
    by id() of its entry. Without one when the database can't be written: the page then goes by its Herdr name."""
    live = [a for a in listing['agents'] if a['kind'] != 'terminal']
    for a in listing['agents']:
        a['character'] = None  # another machine's Marumado has its own
    reached = [s['id'] for s in listing.get('sources') or [] if s['available']]
    try:
        with _lock, transaction.atomic():
            _give(live, project_ids, reached)
    except DatabaseError as exc:
        log.warning('giving agents their characters failed: %s', exc)


def _give(live: list[dict], project_ids: dict[int, int], reached: list[int]) -> None:
    everyone = list(Character.objects.all())
    open_now = {(a['source'], a['pane_id']) for a in live}
    # Free the ones whose agent is gone. A source that doesn't answer says nothing about its agents.
    for c in everyone:
        if c.busy and c.source in reached and (c.source, c.pane_id) not in open_now:
            c.busy = False
            c.save(update_fields=['busy'])
    held = {(c.source, c.pane_id): c for c in everyone if c.busy}
    for a in live:
        at = (a['source'], a['pane_id'])
        c = held.get(at)
        if c is None:
            c = _pick(everyone, at, project_ids.get(id(a)), '' if id(a) in project_ids else f"{a['source']}:{a['cwd']}"[:500])
            c.source, c.pane_id, c.busy = *at, True
            c.save()
            held[at] = c
        a['character'] = shown(c)


def _pick(everyone: list[Character], at: tuple[int, str], project: int | None, folder: str) -> Character:
    crew = [c for c in everyone if not c.busy and c.project_id == project and c.folder == folder]
    if crew:
        # The one this pane had, when an agent starts again in it; else the crew's first.
        return next((c for c in crew if (c.source, c.pane_id) == at), crew[0])
    used = Counter(c.look for c in everyone)
    if len(used) == len(LOOKS):
        # Every look is taken: one that only knew a folder, and that nobody named, moves on.
        if spare := next((c for c in everyone if not c.busy and c.project_id is None and not c.name), None):
            spare.folder, spare.project_id = folder, project
            return spare
    busy = Counter(c.look for c in everyone if c.busy)
    look = min(LOOKS, key=lambda k: (used[k], busy[k]))
    c = Character(look=look, project_id=project, folder=folder)
    everyone.append(c)
    return c


def shown(c: Character) -> dict:
    return {'look': c.look, 'name': c.name or LOOKS.get(c.look, c.look)}


def change(source: int, pane_id: str, name=None, look=None) -> Character:
    """Rename the agent in a pane, or change what it is. An empty name is the look's own. Raises LookupError when no
    agent there has a character, ValueError for a name or a look that won't do."""
    with _lock:
        c = Character.objects.filter(source=source, pane_id=pane_id, busy=True).first()
        if c is None:
            raise LookupError('No such agent open.')
        if look is not None:
            if look not in LOOKS:
                raise ValueError('No such character.')
            c.look = look
        if name is not None:
            if not isinstance(name, str) or len(name := ' '.join(name.split())) > MAX_NAME:
                raise ValueError(f'A name is at most {MAX_NAME} characters.')
            c.name = '' if name == LOOKS[c.look] else name
        c.save()
        return c
