import type { CSSProperties } from 'react'

/**
 * Quiet line icons for the sidebar's own rows (projects keep their emoji or picture). On hover each one makes
 * its own small gesture: a part with `gesture` plays those keyframes around `origin`, and an icon with `whole`
 * moves as one (styles.css, nav-g-*). Nothing moves under prefers-reduced-motion.
 */
type Part = { d?: string; circle?: [number, number, number]; gesture?: string; origin?: string }
type Icon = { whole?: { gesture: string; origin: string }; parts: Part[] }

const GEAR = 'M14.16 7.4 15.86 7.61 15.86 10.39 14.16 10.6 13.78 11.52 14.83 12.87 12.87 14.83 11.52 13.78 10.6 14.16 10.39 15.86 7.61 15.86 7.4 14.16 6.48 13.78 5.13 14.83 3.17 12.87 4.22 11.52 3.84 10.6 2.14 10.39 2.14 7.61 3.84 7.4 4.22 6.48 3.17 5.13 5.13 3.17 6.48 4.22 7.4 3.84 7.61 2.14 10.39 2.14 10.6 3.84 11.52 4.22 12.87 3.17 14.83 5.13 13.78 6.48Z'

const ICONS = {
  home: { parts: [{ d: 'M4 8.2v6c0 .5.4.8.8.8h2.8v-3.6h2.8V15h2.8c.4 0 .8-.3.8-.8v-6' }, { d: 'M2.4 9.2 9 3.2l6.6 6', gesture: 'hop', origin: '9px 9px' }] },
  tasks: { parts: [{ d: 'M3.4 2.8h11.2c.3 0 .6.3.6.6v11.2c0 .3-.3.6-.6.6H3.4c-.3 0-.6-.3-.6-.6V3.4c0-.3.3-.6.6-.6z' }, { d: 'M6 9.2l2.2 2.2L12.2 7', gesture: 'tick', origin: '9px 9.4px' }] },
  universe: { whole: { gesture: 'orbit', origin: '9px 9.9px' }, parts: [{ circle: [9, 4.4, 1.8] }, { circle: [4.4, 12.6, 1.8] }, { circle: [13.6, 12.6, 1.8] }, { d: 'M5.3 11 8.1 6M12.7 11 9.9 6M6.2 12.6h5.6' }] },
  meetings: { parts: [{ d: 'M3.6 4h10.8c.6 0 1 .4 1 1v9c0 .6-.4 1-1 1H3.6c-.6 0-1-.4-1-1V5c0-.6.4-1 1-1zM2.6 7.6h12.8M6 10.8h.01M9 10.8h.01M12 10.8h.01' }, { d: 'M6.2 2.4v3M11.8 2.4v3', gesture: 'hop', origin: '9px 5.4px' }] },
  agents: { parts: [{ d: 'M4.4 6.6h9.2c.7 0 1.2.5 1.2 1.2v5.6c0 .7-.5 1.2-1.2 1.2H4.4c-.7 0-1.2-.5-1.2-1.2V7.8c0-.7.5-1.2 1.2-1.2z' }, { d: 'M9 6.6V4.2M9 2.8v.1', gesture: 'ring', origin: '9px 6.6px' }, { d: 'M6.8 10.2v.8M11.2 10.2v.8', gesture: 'blink', origin: '9px 10.6px' }] },
  settings: { whole: { gesture: 'cog', origin: '9px 9px' }, parts: [{ d: GEAR }, { circle: [9, 9, 2.2] }] },
  start: { parts: [{ d: 'M4.4 15.6V2.6' }, { d: 'M4.4 3.2h9l-2.2 3 2.2 3h-9', gesture: 'wave', origin: '4.4px 6.2px' }] },
} satisfies Record<string, Icon>

export type NavIconName = keyof typeof ICONS

export function NavIcon(props: { name: NavIconName }) {
  const icon: Icon = ICONS[props.name]
  const style = icon.whole ? ({ '--nav-gesture': `nav-g-${icon.whole.gesture}`, transformOrigin: icon.whole.origin } as CSSProperties) : undefined
  return (
    <svg className="nav-icon" data-whole={icon.whole ? 'true' : undefined} style={style} width="18" height="18" viewBox="0 0 18 18" fill="none" stroke="currentColor" strokeWidth="1.4" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true">
      {icon.parts.map((part, index) => {
        const move = part.gesture ? { 'data-move': 'true', style: { '--nav-part': `nav-g-${part.gesture}`, transformOrigin: part.origin } as CSSProperties } : {}
        return part.circle ? <circle key={index} cx={part.circle[0]} cy={part.circle[1]} r={part.circle[2]} {...move} /> : <path key={index} d={part.d} {...move} />
      })}
    </svg>
  )
}
