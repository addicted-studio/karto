import type { ReactNode } from 'react'

interface IconProps {
  className?: string
}

function Icon({ className, children }: IconProps & { children: ReactNode }) {
  return (
    <svg className={className} width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      {children}
    </svg>
  )
}

const stroke = {
  stroke: 'currentColor',
  strokeWidth: 1.5,
  strokeLinecap: 'round' as const,
  strokeLinejoin: 'round' as const,
}

export function PlusIcon() {
  return (
    <Icon>
      <path d="M8 3.2 V12.8" {...stroke} />
      <path d="M3.2 8 H12.8" {...stroke} />
    </Icon>
  )
}

export function PersonIcon() {
  return (
    <Icon>
      <circle cx="8" cy="5.4" r="2.1" {...stroke} />
      <path d="M3.8 13.2 C4.4 10.6 6 9.5 8 9.5 C10 9.5 11.6 10.6 12.2 13.2" {...stroke} />
    </Icon>
  )
}

export function SearchIcon() {
  return (
    <Icon>
      <circle cx="7" cy="7" r="4.25" {...stroke} />
      <path d="M10.4 10.4 L13.4 13.4" {...stroke} />
    </Icon>
  )
}

export function HomeIcon() {
  return (
    <Icon>
      <path d="M2.5 7.2 L8 2.8 L13.5 7.2" {...stroke} />
      <path d="M4.2 6.6 V13 H11.8 V6.6" {...stroke} />
    </Icon>
  )
}

export function MeetingsIcon() {
  return (
    <Icon>
      <circle cx="5.5" cy="6" r="2" {...stroke} />
      <circle cx="10.5" cy="6" r="2" {...stroke} />
      <path d="M2.5 13 C2.5 10.5 4 9.5 5.5 9.5 C7 9.5 8 10.2 8 11" {...stroke} />
      <path d="M8 13 C8 10.5 9 9.5 10.5 9.5 C12 9.5 13.5 10.5 13.5 13" {...stroke} />
    </Icon>
  )
}

export function AgentsIcon() {
  return (
    <Icon>
      <path d="M3.5 5.5 H8.5 V10.5 H3.5 Z" {...stroke} />
      <path d="M8.5 8 H12.5" {...stroke} />
      <circle cx="12.5" cy="8" r="1.4" {...stroke} />
    </Icon>
  )
}

export function ReviewIcon() {
  return (
    <Icon>
      <path d="M3 3.2 H10.2 L13 6.1 V13 H3 Z" {...stroke} />
      <path d="M5 8.2 H11" {...stroke} />
      <path d="M5 10.6 H9" {...stroke} />
    </Icon>
  )
}

export function InboxIcon() {
  return (
    <Icon>
      <path d="M2.5 8.2 H5.7 L6.8 10.4 H9.2 L10.3 8.2 H13.5 V12.6 H2.5 Z" {...stroke} />
      <path d="M2.5 8.2 L4 3.4 H12 L13.5 8.2" {...stroke} />
    </Icon>
  )
}

export function BoardIcon() {
  return (
    <Icon>
      <rect x="2" y="2.5" width="3.2" height="11" rx="0.8" {...stroke} />
      <rect x="6.4" y="2.5" width="3.2" height="11" rx="0.8" {...stroke} />
      <rect x="10.8" y="2.5" width="3.2" height="11" rx="0.8" {...stroke} />
    </Icon>
  )
}

export function ListIcon() {
  return (
    <Icon>
      <path d="M2.4 4.2 H3.2" {...stroke} />
      <path d="M2.4 8 H3.2" {...stroke} />
      <path d="M2.4 11.8 H3.2" {...stroke} />
      <path d="M5.2 4.2 H13.6" {...stroke} />
      <path d="M5.2 8 H13.6" {...stroke} />
      <path d="M5.2 11.8 H13.6" {...stroke} />
    </Icon>
  )
}

export function FolderIcon() {
  return (
    <Icon>
      <path d="M2 5.4 V12.6 H14 V5.4 H8.6 L7.3 3.4 H2 Z" {...stroke} />
    </Icon>
  )
}

export function NoteIcon() {
  return (
    <Icon>
      <path d="M4 2.4 H9.2 L12.4 5.6 V13.6 H4 Z" {...stroke} />
      <path d="M9.2 2.6 V5.6 H12.2" {...stroke} />
    </Icon>
  )
}

export function FileIcon() {
  return (
    <Icon>
      <path d="M4 2.4 H9.2 L12.4 5.6 V13.6 H4 Z" {...stroke} />
      <path d="M6 8.2 H10" {...stroke} />
      <path d="M6 10.6 H10" {...stroke} />
    </Icon>
  )
}

export function ChevronIcon({ expanded }: { expanded: boolean }) {
  return (
    <svg className={expanded ? 'chevron-icon expanded' : 'chevron-icon'} width="16" height="16" viewBox="0 0 16 16" fill="none" aria-hidden="true">
      <path d="M6 3.5 L10.5 8 L6 12.5" {...stroke} />
    </svg>
  )
}

export function SettingsIcon() {
  return (
    <Icon>
      <path d="M2 4.5 H14" {...stroke} />
      <path d="M2 8 H14" {...stroke} />
      <path d="M2 11.5 H14" {...stroke} />
      <circle className="knob" cx="5.5" cy="4.5" r="1.4" {...stroke} />
      <circle className="knob" cx="10.5" cy="8" r="1.4" {...stroke} />
      <circle className="knob" cx="7" cy="11.5" r="1.4" {...stroke} />
    </Icon>
  )
}

export function StorageIcon() {
  return (
    <Icon>
      <ellipse cx="8" cy="4" rx="5" ry="2" {...stroke} />
      <path d="M3 4 V12 C3 13.1 5.2 14 8 14 C10.8 14 13 13.1 13 12 V4" {...stroke} />
      <path d="M3 8 C3 9.1 5.2 10 8 10 C10.8 10 13 9.1 13 8" {...stroke} />
    </Icon>
  )
}

export function CloseIcon() {
  return (
    <Icon>
      <path d="M4 4 L12 12 M12 4 L4 12" {...stroke} />
    </Icon>
  )
}

export function ExpandIcon() {
  return (
    <Icon>
      <path d="M9 3 H13 V7 M13 3 L8.5 7.5 M7 13 H3 V9 M3 13 L7.5 8.5" {...stroke} />
    </Icon>
  )
}

export function FilterIcon() {
  return (
    <Icon>
      <path d="M2.5 4 H13.5 M4.5 8 H11.5 M6.5 12 H9.5" {...stroke} />
    </Icon>
  )
}

export function HelperIcon() {
  return (
    <Icon>
      <circle cx="8" cy="8" r="5" {...stroke} />
      <circle cx="8" cy="8" r="1.4" fill="currentColor" />
    </Icon>
  )
}
