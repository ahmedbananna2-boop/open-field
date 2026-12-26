import { Clapperboard, House, Image as ImageIcon, Plug, type LucideIcon } from 'lucide-react';

export type NavPlacement = 'primary' | 'secondary' | 'footer';

export interface NavItem {
  to: string;
  label: string;
  icon: LucideIcon;
  end?: boolean;
  placement: NavPlacement;
  /** Shown as a primary bottom tab on mobile. */
  mobileTab?: boolean;
  /** Listed in the mobile More sheet (and optionally desktop sidebar). */
  more?: boolean;
}

/**
 * Phase-gated navigation. Entries are added by the task that ships the page;
 * the shell renders only entries present here.
 */
export const NAV_ITEMS: NavItem[] = [
  {
    to: '/',
    label: 'Home',
    icon: House,
    end: true,
    placement: 'primary',
    mobileTab: true,
  },
  {
    to: '/image',
    label: 'Image',
    icon: ImageIcon,
    placement: 'primary',
    mobileTab: true,
  },
  {
    to: '/video',
    label: 'Video',
    icon: Clapperboard,
    placement: 'primary',
    mobileTab: true,
  },
  {
    to: '/connections',
    label: 'Connections',
    icon: Plug,
    placement: 'secondary',
    more: true,
  },
];
