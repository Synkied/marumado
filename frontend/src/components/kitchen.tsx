import { createElement, Fragment, type ReactNode } from 'react'
import type { AgentStatus } from '../lib/types'

/* The kitchen: every look an agent can have, drawn in a 96 × 96 window, standing on y = 86. Their keys, and the names
   they come with, are the backend's (core/characters.py LOOKS). Materials are Marumado's own and follow the theme
   (pet.css --k-*); food and the light of the state are the only colours. */

const K = {
  cream: 'var(--k-cream)',
  cream2: 'var(--k-cream-2)',
  ink: 'var(--k-ink)',
  ink2: 'var(--k-ink-2)',
  stone: 'var(--k-stone)',
  stone2: 'var(--k-stone-2)',
  wood: 'var(--k-wood)',
  wood2: 'var(--k-wood-2)',
  walnut: 'var(--k-walnut)',
  walnut2: 'var(--k-walnut-2)',
  oak: 'var(--k-oak)',
  oak2: 'var(--k-oak-2)',
  glass: 'var(--k-glass)',
}

/** What is served. */
const F = {
  white: '#fbf8f1',
  yolk: '#d9a441',
  noodle: '#e4cb90',
  noodle2: '#c9a962',
  broth: '#b07f45',
  leek: '#7f9a6b',
  leek2: '#5f7d57',
  nori: '#2f3b33',
  salmon: '#d18b6b',
  salmon2: '#e3b39b',
  pork: '#c79a80',
  bean: '#8a4a3a',
  matcha: '#93a763',
  foam: '#b7c78b',
  coffee: '#5b3a28',
  buckwheat: '#a08e74',
  buckwheat2: '#c9b998',
}

const DARK = '#23221f'
const PALE = '#fbf8f1'

type Point = [number, number]

const all = (...parts: ReactNode[]) => createElement(Fragment, null, ...parts)
const path = (d: string, fill: string) => <path d={d} fill={fill} />
const disc = (x: number, y: number, r: number, fill: string) => <circle cx={x} cy={y} r={r} fill={fill} />
const oval = (x: number, y: number, rx: number, ry: number, fill: string) => <ellipse cx={x} cy={y} rx={rx} ry={ry} fill={fill} />
const box = (x: number, y: number, w: number, h: number, r: number, fill: string) => <rect x={x} y={y} width={w} height={h} rx={r} fill={fill} />
const line = (d: string, stroke: string, width: number) => <path d={d} fill="none" stroke={stroke} strokeWidth={width} strokeLinecap="round" strokeLinejoin="round" />
const at = (transform: string, ...parts: ReactNode[]) => createElement('g', { transform }, ...parts)
const each = <T,>(items: T[], draw: (item: T, i: number) => ReactNode) => all(...items.map(draw))

/** A bowl, from its rim at `y`: half as wide as `w`, `h` deep. */
const bowl = (y: number, w: number, h: number, fill: string) =>
  path(`M${48 - w} ${y}H${48 + w}C${48 + w} ${y + h * 0.62} ${48 + w * 0.6} ${y + h} ${48 + w * 0.42} ${y + h}H${48 - w * 0.42}C${48 - w * 0.6} ${y + h} ${48 - w} ${y + h * 0.62} ${48 - w} ${y}Z`, fill)

type Look = {
  /** what it is, in words */
  what: string
  body: ReactNode
  lid?: ReactNode
  /** what stands behind it, or in it: a pestle */
  back?: ReactNode
  /** what it holds once it is served, drawn behind its rim, or over it (`over`) */
  food?: ReactNode
  over?: boolean
  /** what it holds while it is at work */
  cooking?: ReactNode
  eyes: Point[]
  /** dark eyes on a pale face, or pale on a dark one */
  ink: string
  /** when the food takes the face: the eyes go there */
  served?: { eyes: Point[]; ink: string }
  /** where it steams from */
  top?: number
  /** the lip it spills over */
  lip?: Point
  /** how it goes about its work; it steams otherwise */
  works?: 'chop' | 'stir' | 'grind' | 'plate'
  /** how it rests: upside down to dry, laid on its side, or just shut */
  rests: 'flipped' | 'laid' | 'shut'
}

const LOOKS: Record<string, Look> = {
  ramen: {
    what: 'Ramen bowl',
    body: all(bowl(46, 40, 36, K.ink), box(6, 44, 84, 6, 3, K.cream), box(34, 80, 28, 5, 1.5, K.ink2), line('M14 56l5 5l5 -5l5 5M82 56l-5 5l-5 -5l-5 5', K.wood, 2)),
    food: all(
      line('M64 44L88 10M70 44L95 15', K.wood, 3),
      oval(48, 44, 35, 8, F.broth),
      line('M20 42q5 -7 10 0t10 0t10 0t10 0', F.noodle, 4),
      line('M24 37q5 -6 10 0t10 0', F.noodle2, 3),
      box(17, 21, 13, 23, 1.5, F.nori),
      oval(48, 35, 10, 8.8, F.white),
      disc(48, 35.5, 5, F.yolk),
      oval(66, 39, 9, 6, F.pork),
      disc(66, 39, 3, F.salmon2),
    ),
    eyes: [[38, 65], [58, 65]], ink: PALE, top: 38, lip: [8, 46], rests: 'flipped',
  },
  donburi: {
    what: 'Donburi',
    body: all(bowl(44, 33, 40, K.cream), line('M17 54H79', K.ink, 2.4), line('M20 60H76', K.ink, 1.2), box(35, 82, 26, 4, 1.5, K.cream2)),
    food: all(
      path('M16 45C20 22 76 22 80 45Z', F.white),
      path('M18 40C26 24 48 26 52 34C46 42 28 46 18 40Z', F.salmon),
      line('M27 37l5 -7M35 38l5 -8', F.salmon2, 1.8),
      disc(62, 34, 7, F.yolk),
      disc(50, 27, 2, F.leek2),
      disc(56, 25, 2, F.leek),
      disc(45, 30, 2, F.leek),
    ),
    eyes: [[39, 70], [57, 70]], ink: DARK, top: 36, lip: [16, 45], rests: 'flipped',
  },
  steamer: {
    what: 'Bamboo steamer',
    body: all(
      box(14, 60, 68, 25, 4, K.oak),
      box(14, 43, 68, 17, 4, K.oak),
      line('M14 60H82', K.wood2, 2.4),
      box(14, 78, 68, 4, 0, K.oak2),
      box(14, 48, 68, 3, 0, K.oak2),
    ),
    lid: all(path('M14 43C18 30 78 30 82 43Z', K.oak2), line('M24 39L40 33M36 41L60 33M54 41L74 36', K.oak, 2), box(42, 27, 12, 5, 2, K.wood2)),
    food: each([[30, 38], [49, 36], [67, 38]], ([x, y]) =>
      all(path(`M${x - 11} 45C${x - 13} ${y - 10} ${x + 13} ${y - 10} ${x + 11} 45Z`, F.white), line(`M${x} ${y - 6}v4M${x - 4} ${y - 4}l2 4M${x + 4} ${y - 4}l-2 4`, K.cream2, 1.4)),
    ),
    eyes: [[38, 69], [58, 69]], ink: DARK, top: 26, lip: [15, 45], rests: 'shut',
  },
  teapot: {
    what: 'Iron teapot',
    body: all(
      line('M24 46C22 10 74 10 72 46', K.walnut, 5),
      line('M20 62L6 48', K.ink, 9),
      path('M16 62C16 48 28 43 48 43C68 43 80 48 80 62C80 77 70 85 58 85H38C26 85 16 77 16 62Z', K.ink),
      each([28, 36, 44, 52, 60, 68], (x) => disc(x, 52, 1.4, K.ink2)),
    ),
    lid: all(path('M34 44C36 36 60 36 62 44Z', K.ink2), disc(48, 35, 4, K.wood)),
    eyes: [[39, 66], [57, 66]], ink: PALE, top: 24, lip: [6, 50], rests: 'shut',
  },
  bento: {
    what: 'Bento',
    body: all(box(10, 46, 76, 38, 6, K.ink), box(10, 52, 76, 4, 0, K.wood)),
    lid: all(box(7, 37, 82, 11, 4, K.walnut), box(40, 35, 16, 15, 2, K.oak)),
    food: all(
      path('M14 47C14 30 42 30 42 47Z', F.white),
      box(20, 35, 14, 5, 1, F.nori),
      disc(52, 40, 7, F.yolk),
      oval(64, 41, 7, 6, F.salmon),
      path('M70 47C70 30 84 32 84 47Z', F.leek),
      line('M46 47h26', F.leek2, 3),
    ),
    eyes: [[37, 69], [59, 69]], ink: PALE, top: 30, lip: [11, 48], rests: 'shut',
  },
  // A ribbed cone over a glass server: it drips while it works, and the server is full once it is done.
  v60: {
    what: 'V60 dripper',
    body: all(
      line('M71 56C88 54 88 76 70 75', K.ink, 5),
      path('M30 50H66L72 78C73 82 70 85 66 85H30C26 85 23 82 24 78Z', K.glass),
      line('M78 18C92 18 88 36 70 35', K.cream, 5),
      path('M18 12H78L56 42H40Z', K.cream),
      line('M28 17L43 39M68 17L53 39', K.cream2, 2),
      box(15, 9, 66, 5, 2.5, K.cream2),
      box(28, 41, 40, 6, 3, K.cream),
      box(30, 47, 36, 4, 1, K.ink),
    ),
    cooking: all(path('M26.500 70H69.500L71.500 79C72 82 69 84 66 84H30C27 84 24 82 24.500 79Z', F.coffee), line('M48 52V68', F.coffee, 2.4)),
    food: path('M28.500 57H67.500L71.500 79C72 82 69 84 66 84H30C27 84 24 82 24.500 79Z', F.coffee),
    over: true,
    eyes: [[41, 25], [55, 25]], ink: DARK, top: 7, lip: [18, 12], rests: 'shut',
  },
  sushi: {
    what: 'Sushi board',
    body: all(box(8, 58, 80, 16, 3, K.wood), box(17, 74, 12, 11, 1.5, K.wood2), box(67, 74, 12, 11, 1.5, K.wood2), box(8, 58, 80, 3, 1.5, K.oak)),
    food: all(nigiri(26, F.salmon), nigiri(50, F.yolk, true), nigiri(73, F.pork)),
    cooking: nigiri(26, F.salmon),
    eyes: [[39, 67], [57, 67]], ink: DARK, works: 'plate', rests: 'shut',
  },
  casserole: {
    what: 'Casserole',
    body: all(box(5, 54, 86, 9, 4.5, K.ink2), path('M13 48H83V74C83 81 78 85 71 85H25C18 85 13 81 13 74Z', K.ink)),
    lid: all(path('M11 48C15 35 81 35 85 48Z', K.ink), box(11, 45, 74, 4, 2, K.ink2), box(42, 28, 12, 9, 3, K.wood)),
    food: all(
      path('M15 48C22 32 74 32 81 48Z', F.bean),
      disc(34, 41, 5, F.salmon),
      disc(50, 38, 6, F.pork),
      disc(64, 42, 5, F.salmon),
      line('M43 44l5 -3M57 45l4 -4', F.leek, 2.4),
    ),
    eyes: [[38, 67], [58, 67]], ink: PALE, top: 28, lip: [13, 49], rests: 'shut',
  },
  matcha: {
    what: 'Matcha bowl',
    body: all(
      path('M14 44L82 41C84 64 76 82 62 84H34C20 82 12 64 14 44Z', K.stone),
      path('M14 44L82 41L81 52C68 60 60 50 48 56C36 61 24 58 15 54Z', K.ink),
      box(36, 83, 24, 4, 1.5, K.stone2),
    ),
    food: all(oval(48, 43, 33, 7, F.matcha), disc(36, 40, 3, F.foam), disc(45, 39, 2.4, F.foam), disc(56, 39, 3.4, F.foam), disc(64, 41, 2, F.foam)),
    eyes: [[39, 69], [57, 69]], ink: DARK, top: 36, lip: [14, 45], rests: 'flipped',
  },
  pan: {
    what: 'Frying pan',
    body: all(box(62, 8, 11, 36, 5.5, K.wood), disc(46, 56, 30, K.ink), disc(46, 56, 24, K.ink2)),
    food: all(path('M28 54C26 42 38 36 48 38C60 34 70 46 66 56C70 68 56 76 46 73C34 76 24 66 28 54Z', F.white), disc(47, 50, 8.5, F.yolk)),
    over: true,
    eyes: [[38, 60], [55, 60]], ink: PALE, served: { eyes: [[39, 64], [55, 64]], ink: DARK }, top: 24, lip: [18, 56], rests: 'shut',
  },
  sake: {
    what: 'Sake flask',
    body: all(
      path('M30 14H54C54 22 50 26 50 32C64 40 68 52 66 66C65 78 58 85 42 85C26 85 19 78 18 66C16 52 20 40 34 32C34 26 30 22 30 14Z', K.cream),
      box(29, 12, 26, 5, 2.5, K.cream2),
      line('M19 60Q42 68 66 60', K.ink, 2.4),
      line('M20 55Q42 62 65 55', K.ink, 1.2),
      path('M68 68H90L87 85H71Z', K.cream),
      line('M69 73h20', K.ink, 1.6),
    ),
    food: oval(79, 69, 10, 2.6, F.matcha),
    over: true,
    eyes: [[34, 48], [50, 48]], ink: DARK, top: 10, lip: [30, 15], rests: 'laid',
  },
  soup: {
    what: 'Soup bowl',
    body: all(bowl(52, 31, 30, K.walnut), box(17, 50, 62, 4, 2, K.walnut2), box(36, 80, 24, 5, 1.5, K.walnut2)),
    lid: all(path('M20 50C22 34 74 34 76 50Z', K.walnut), box(39, 33, 18, 6, 2, K.walnut2), line('M28 45q6 -6 14 -7', K.oak, 2)),
    food: all(
      oval(48, 51, 28, 6, F.noodle2),
      box(32, 43, 10, 8, 1.5, F.white),
      box(45, 41, 10, 9, 1.5, F.white),
      disc(61, 49, 2.6, F.leek2),
      disc(66, 50, 2.2, F.leek),
      disc(28, 50, 2.4, F.leek2),
    ),
    eyes: [[39, 66], [57, 66]], ink: PALE, top: 32, lip: [18, 52], rests: 'flipped',
  },
  hotpot: {
    what: 'Clay hotpot',
    body: all(box(4, 52, 88, 8, 4, K.stone2), path('M11 52H85C86 70 72 85 60 85H36C24 85 10 70 11 52Z', K.stone), line('M18 64q8 5 15 2M78 64q-8 5 -15 2', K.cream, 2)),
    lid: all(path('M12 51C14 32 82 32 84 51Z', K.cream), line('M26 45q10 -7 20 -7', K.stone, 2.4), box(38, 27, 20, 8, 4, K.stone2)),
    food: all(oval(48, 51, 34, 7, F.broth), disc(30, 47, 6, F.leek), box(40, 40, 11, 10, 2, F.white), disc(60, 46, 6.5, F.salmon), disc(71, 48, 5, F.yolk)),
    eyes: [[39, 71], [57, 71]], ink: DARK, top: 26, lip: [11, 52], rests: 'shut',
  },
  soba: {
    what: 'Soba tray',
    body: all(
      box(6, 60, 84, 20, 4, K.walnut),
      each([0, 1, 2, 3, 4, 5, 6, 7, 8], (k) => box(11 + k * 8.8, 57, 5, 6, 1, K.oak)),
      box(12, 80, 10, 5, 1, K.walnut2),
      box(74, 80, 10, 5, 1, K.walnut2),
    ),
    food: all(
      path('M16 58C14 34 66 30 68 58Z', F.buckwheat),
      line('M20 55q8 -14 18 -8t22 4M24 48q10 -12 20 -7t18 10M30 42q10 -7 22 0', F.buckwheat2, 2.6),
      each([[36, 38], [42, 36], [47, 38], [39, 41]], ([x, y]) => box(x, y, 6, 2, 0.6, F.nori)),
      path('M72 44H88L86 58H74Z', K.ink),
    ),
    cooking: all(path('M16 58C15 44 46 42 48 58Z', F.buckwheat), line('M20 56q8 -9 16 -5t9 3', F.buckwheat2, 2.6)),
    eyes: [[39, 70], [57, 70]], ink: PALE, works: 'plate', rests: 'shut',
  },
  cup: {
    what: 'Tea cup',
    body: all(
      box(22, 26, 52, 59, 8, K.cream),
      path('M22 56C34 50 42 62 54 56C62 52 70 54 74 56V77C74 82 71 85 66 85H30C25 85 22 82 22 77Z', K.wood),
      box(22, 26, 52, 4, 2, K.cream2),
    ),
    food: all(oval(48, 27, 25, 4, F.matcha), line('M50 27V12', F.leek2, 2), path('M50 14C56 6 64 8 66 10C62 17 55 18 50 14Z', F.leek)),
    eyes: [[39, 44], [57, 44]], ink: DARK, top: 20, lip: [23, 28], rests: 'shut',
  },
  soy: {
    what: 'Soy bottle',
    body: all(
      path('M40 22H56V32C70 38 74 50 74 62V78C74 83 71 85 67 85H29C25 85 22 83 22 78V62C22 50 26 38 40 32Z', K.walnut),
      box(22, 56, 52, 20, 0, K.cream),
      box(37, 14, 22, 10, 3, K.ink),
      path('M38 18L28 14L38 24Z', K.ink),
    ),
    eyes: [[39, 66], [57, 66]], ink: DARK, lip: [30, 16], works: 'grind', rests: 'laid',
  },
  mortar: {
    what: 'Mortar',
    back: at('rotate(24 60 40)', box(54, 2, 12, 48, 6, K.oak)),
    body: all(bowl(44, 36, 40, K.walnut), box(10, 42, 76, 6, 3, K.cream), line('M22 54l4 8M30 54l3 6M74 54l-4 8M66 54l-3 6', K.walnut2, 2)),
    food: all(oval(48, 43, 30, 5, F.noodle2), each([[34, 40], [44, 38], [56, 41], [40, 42]], ([x, y]) => disc(x, y, 2.2, F.bean))),
    eyes: [[39, 69], [57, 69]], ink: PALE, works: 'grind', rests: 'flipped',
  },
  mill: {
    what: 'Pepper mill',
    body: all(path('M32 42H64C58 52 62 62 68 76V85H28V76C34 62 38 52 32 42Z', K.walnut), box(28, 78, 40, 7, 2, K.walnut2)),
    lid: all(path('M30 42C26 26 36 16 48 16C60 16 70 26 66 42Z', K.walnut), disc(48, 12, 5, K.oak), box(30, 39, 36, 4, 1, K.oak)),
    eyes: [[40, 31], [56, 31]], ink: PALE, works: 'grind', rests: 'laid',
  },
  board: {
    what: 'Chopping board',
    body: all(
      box(40, 6, 16, 24, 7, K.oak),
      box(18, 24, 60, 61, 9, K.oak),
      disc(48, 14, 3.4, K.walnut2),
      line('M26 36V74M70 36V74', K.oak2, 2),
      line('M34 80h28', K.oak2, 2),
    ),
    food: each([0, 1, 2, 3], (k) => all(disc(30 + k * 12, 79, 5, k % 2 ? F.leek : F.leek2), disc(30 + k * 12, 79, 2, F.white))),
    over: true,
    eyes: [[38, 52], [58, 52]], ink: DARK, works: 'grind', rests: 'laid',
  },
  knife: {
    what: 'Kitchen knife',
    body: all(
      path('M30 8C50 10 62 22 62 40V54H30Z', K.cream),
      path('M30 8C50 10 62 22 62 40V54H54V40C54 26 46 14 30 8Z', K.stone),
      box(30, 52, 20, 5, 1, K.stone2),
      box(31, 57, 17, 28, 5, K.walnut),
      disc(39.5, 65, 1.8, K.oak),
      disc(39.5, 76, 1.8, K.oak),
    ),
    eyes: [[37, 39], [50, 39]], ink: DARK, works: 'chop', rests: 'laid',
  },
  whisk: {
    what: 'Tea whisk',
    body: all(
      path('M38 8H58V40H38Z', K.oak),
      box(36, 36, 24, 6, 2, K.ink),
      path('M38 42H58C66 56 74 70 70 85H26C22 70 30 56 38 42Z', K.oak),
      line('M40 72L34 84M48 72V84M56 72L62 84M30 70L27 82M66 70L69 82', K.wood2, 2),
    ),
    eyes: [[41, 60], [55, 60]], ink: DARK, works: 'stir', rests: 'laid',
  },
  grater: {
    what: 'Grater',
    body: all(
      line('M36 20C36 4 60 4 60 20', K.ink, 6),
      path('M30 20H66L76 85H20Z', K.stone),
      each([0, 1, 2], (row) => each([0, 1, 2, 3], (k) => disc(34 + k * 9.3 - row * 0.5, 60 + row * 8, 2, K.ink2))),
      box(29, 18, 38, 5, 2, K.ink),
    ),
    eyes: [[39, 39], [57, 39]], ink: DARK, works: 'grind', rests: 'laid',
  },
  ladle: {
    what: 'Ladle',
    body: all(box(43, 36, 10, 50, 5, K.wood), oval(48, 30, 26, 23, K.wood), oval(48, 30, 20, 17, K.oak)),
    eyes: [[40, 31], [56, 31]], ink: DARK, works: 'stir', rests: 'laid',
  },
  fork: {
    what: 'Fork',
    body: all(
      each([24, 38, 51, 64], (x) => box(x, 6, 8, 32, 4, K.stone)),
      path('M24 30H72C72 50 62 58 54 60H42C34 58 24 50 24 30Z', K.stone),
      box(43, 56, 10, 30, 5, K.stone),
    ),
    eyes: [[39, 43], [57, 43]], ink: DARK, works: 'stir', rests: 'laid',
  },
}

function nigiri(x: number, topping: string, band = false) {
  return all(
    box(x - 9, 46, 19, 12, 5, F.white),
    path(`M${x - 12} 50C${x - 12} 37 ${x + 12} 37 ${x + 12} 50Z`, topping),
    band ? box(x - 3, 39, 6, 19, 0, F.nori) : line(`M${x - 5} 47l3 -7M${x + 2} 47l3 -7`, F.salmon2, 1.6),
  )
}

export const LOOK_KEYS = Object.keys(LOOKS)
export const isLook = (look: string | undefined): look is string => !!look && Object.hasOwn(LOOKS, look)
export const lookWords = (look: string) => LOOKS[look]?.what ?? ''

/** At work, looking down at it; wide open when it needs you; content once it is done; closed at rest. */
function eyes(status: AgentStatus, points: Point[], ink: string) {
  return each(points, ([x, y]) => {
    if (status === 'done') return line(`M${x - 3.8} ${y + 1.2}q3.8 -5.4 7.6 0`, ink, 2.4)
    if (status === 'idle' || status === 'unknown') return line(`M${x - 3.8} ${y}q3.8 3 7.6 0`, ink, 2.25)
    if (status === 'blocked') return all(ink === DARK && disc(x, y, 6.6, DARK), disc(x, y, 5.25, PALE), disc(x, y, 2.85, DARK))
    return disc(x, y + 1.5, 3, ink)
  })
}

const MOSS = 'var(--moss)'
const SIGNAL = 'var(--signal)'

/** One steams, is used or is laid out. */
function working(k: Look) {
  const face = eyes('working', k.eyes, k.ink)
  const whole = all(k.back, k.body, k.lid, face)
  switch (k.works) {
    case 'plate':
      return all(k.body, k.cooking, face, line('M62 46l8 -8M76 50V38M88 52l6 -6', MOSS, 4))
    case 'chop':
      return all(at('rotate(16 40 86)', whole), line('M72 60l8 -6M74 70h10M72 80l8 5', MOSS, 4))
    case 'stir':
      return all(at('rotate(-13 48 60)', whole), line('M16 84Q48 98 80 84M8 76Q10 82 14 84', MOSS, 4))
    case 'grind':
      return all(at('rotate(8 48 86)', whole), line('M14 20q-8 12 -2 24M82 20q8 12 2 24', MOSS, 4))
  }
  const y = (k.top ?? 30) - (k.lid ? 7 : 0)
  return all(
    k.body,
    k.cooking,
    k.lid && at('translate(0 -5) rotate(-7 48 44)', k.lid),
    face,
    line(`M39 ${y}q-6 -5 0 -10t0 -10M57 ${y}q-6 -5 0 -10t0 -10`, 'var(--k-steam)', 4),
  )
}

const TILT = (-24 * Math.PI) / 180

/** One tips over and spills; a tool, or a cold dish, rattles. */
function blocked(k: Look) {
  const face = eyes('blocked', k.eyes, k.ink)
  if (k.works === 'plate')
    return all(at('translate(6 0) rotate(-20 30 86)', k.body, face), at('translate(-6 14) rotate(-34 40 50) scale(.9)', k.food), line('M70 24q12 4 14 16M76 12q18 6 20 24', SIGNAL, 4.4))
  if (!k.lip) return all(at('translate(-8 0) rotate(24 62 86)', k.back, k.body, k.lid, face), line('M12 70q-8 -14 0 -28M1 76q-12 -20 0 -40', SIGNAL, 4.4))
  // Where its lip is once it has tipped: the spill runs from there to the floor.
  const [dx, dy] = [k.lip[0] - 30, k.lip[1] - 86]
  const x = Math.round(44 + dx * Math.cos(TILT) - dy * Math.sin(TILT))
  const y = Math.round(86 + dx * Math.sin(TILT) + dy * Math.cos(TILT))
  return all(
    oval(x + 4, 88, 24, 5, SIGNAL),
    k.lid && at('translate(22 -16) rotate(22 60 40)', k.lid),
    at('translate(14 0) rotate(-24 30 86)', k.body, face),
    path(`M${x + 7} ${y - 4}C${x - 6} ${y - 4} ${x - 6} ${y + 8} ${x - 5} 88H${x + 5}C${x + 4} ${y + 14} ${x + 4} ${y + 8} ${x + 12} ${y + 3}Z`, SIGNAL),
  )
}

/** Served, on a tray in the light of a finished turn. */
function done(k: Look) {
  const face = eyes('done', k.served?.eyes ?? k.eyes, k.served?.ink ?? k.ink)
  const tray = path('M2 86H94L88 93H8Z', 'var(--done)')
  if (!k.food) return all(tray, k.back, k.body, k.lid, face)
  return k.over ? all(tray, k.body, k.food, face) : all(tray, k.back, k.food, k.body, face)
}

/** Washed up and put away. */
function idle(k: Look) {
  if (k.rests === 'flipped')
    return all(
      at('translate(0 128) scale(1 -1)', k.body),
      eyes('idle', k.eyes.map(([x, y]): Point => [x, 128 - y]), k.ink),
    )
  const whole = all(k.back, k.body, k.lid, eyes('idle', k.eyes, k.ink))
  return k.rests === 'laid' ? at(`translate(4 ${k.works === 'grind' || k.lip ? 7 : 12}) rotate(-84 48 56)`, whole) : whole
}

/** One look, doing what its agent does. */
export function Drawing({ look, status }: { look: string; status: AgentStatus }) {
  const k = LOOKS[look] ?? LOOKS.ramen
  const pose = status === 'working' ? working(k) : status === 'blocked' ? blocked(k) : status === 'done' ? done(k) : status === 'idle' ? idle(k) : all(k.back, k.body, k.lid, eyes('unknown', k.eyes, k.ink))
  return (
    <svg className="pet__drawing" viewBox="0 0 96 96" aria-hidden="true">
      <rect y="84" width="96" height="14" fill="#000" opacity="0.12" />
      {at('translate(48 84) scale(.8) translate(-48 -86)', pose)}
    </svg>
  )
}
