// Existing IDs are also used by the debug hook, reminders and stored preferences.
export const pages = {
  expanded: {name: 'Media', icon: 'audio-x-generic-symbolic'},
  hub: {name: 'Hub', icon: 'view-grid-symbolic'},
  tasks: {name: 'Calendar', icon: 'x-office-calendar-symbolic'},
  shelf: {name: 'Shelf & OCR', icon: 'folder-symbolic'},
  ask: {name: 'Mirai AI', icon: 'chat-message-new-symbolic'},
} as const;

export type Page = keyof typeof pages;
export const allPages: readonly Page[] = Object.freeze(Object.keys(pages) as Page[]);

export const activities = {
  expanded: {...pages.expanded, module: 'media'},
  timer: {name: 'Focus', icon: 'alarm-symbolic', module: 'timer'},
  water: {name: 'Water', icon: 'weather-showers-symbolic', module: 'water'},
  prayer: {name: 'Prayer', icon: 'weather-clear-symbolic', module: 'prayer'},
  widgets: {name: 'Widgets', icon: 'view-grid-symbolic', module: 'widgets'},
  today: {name: 'Today', icon: 'x-office-calendar-symbolic', module: 'today'},
  tasks: {...pages.tasks, module: 'tasks'},
  shelf: {...pages.shelf, name: 'File and text shelf', module: 'shelf'},
  ask: {...pages.ask, module: 'ask'},
  capture: {name: 'Capture', icon: 'camera-photo-symbolic', module: 'capture'},
} as const;

export type Activity = keyof typeof activities;
export type HubSection = Exclude<Activity, Page>;
export type Destination = Page | HubSection;
export const hubSections: readonly HubSection[] = ['timer', 'water', 'prayer', 'widgets', 'today', 'capture'];

export function isPage(key: string): key is Page {
  return allPages.some((id) => id === key);
}

export function pageFor(target: Destination): Page {
  return isPage(target) ? target : 'hub';
}

export function available(page: Page, enabled: (module: string) => boolean) {
  if (page === 'hub') return hubSections.some((id) => enabled(activities[id].module));
  return enabled(activities[page].module) || (page === 'shelf' && enabled('ocr'));
}

export const widgets = {
  weather: 'Weather',
  prayer: 'Next prayer',
  timer: 'Focus today',
  battery: 'Battery',
  countdown: 'Countdown',
  tasks: 'This week',
  water: 'Water',
  world: 'World clock',
  moon: 'Moon',
} as const;
export type Widget = keyof typeof widgets;
export const widgetIds = Object.keys(widgets) as Widget[];
export function widgetPair(first: string, second: string): Widget[] {
  return [
    ...new Set([
      ...widgetIds.filter((w) => w === first),
      ...widgetIds.filter((w) => w === second),
      'tasks' as const,
      'water' as const,
    ]),
  ].slice(0, 2);
}
