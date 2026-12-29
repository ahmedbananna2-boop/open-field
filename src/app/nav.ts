import {
  Activity,
  Clapperboard,
  FolderOpen,
  House,
  Image as ImageIcon,
  Plug,
  Settings,
  Sparkles,
  Users,
  type LucideIcon,
} from 'lucide-react';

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
 * Phase-gated navigation. Phase 1 ships Home, Image, Video, Library, Activity,
 * Connections, Settings, and What's New.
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
    to: '/library',
    label: 'Library',
    icon: FolderOpen,
    placement: 'primary',
    mobileTab: true,
  },
  {
    to: '/characters',
    label: 'Characters',
    icon: Users,
    placement: 'primary',
    more: true,
  },
  {
    to: '/activity',
    label: 'Activity',
    icon: Activity,
    placement: 'primary',
    more: true,
  },
  {
    to: '/connections',
    label: 'Connections',
    icon: Plug,
    placement: 'secondary',
    more: true,
  },
  {
    to: '/settings',
    label: 'Settings',
    icon: Settings,
    end: true,
    placement: 'secondary',
    more: true,
  },
  {
    to: '/settings/about',
    label: "What's New",
    icon: Sparkles,
    placement: 'footer',
    more: true,
  },
];
