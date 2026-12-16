// Einfache, eigene SVG-Symbole für die Geräte (zentriert um 0,0, ca. 52×44 groß).
import type { DeviceType } from '../model/topology';

const S = 'stroke="var(--icon-stroke)" stroke-width="2" fill="var(--icon-fill)" stroke-linejoin="round"';
const L = 'stroke="var(--icon-stroke)" stroke-width="2" fill="none" stroke-linecap="round" stroke-linejoin="round"';

const ICONS: Record<DeviceType, string> = {
  pc: `<rect x="-22" y="-24" width="44" height="31" rx="3" ${S}/>
       <rect x="-17" y="-19" width="34" height="21" fill="var(--icon-screen)"/>
       <path d="M-6 7 L-8 15 L8 15 L6 7" ${S}/>
       <line x1="-14" y1="16" x2="14" y2="16" ${L}/>`,
  laptop: `<rect x="-18" y="-20" width="36" height="24" rx="2" ${S}/>
       <rect x="-14" y="-16" width="28" height="16" fill="var(--icon-screen)"/>
       <path d="M-25 6 L25 6 L21 14 L-21 14 Z" ${S}/>`,
  phone: `<rect x="-11" y="-23" width="22" height="40" rx="4" ${S}/>
       <rect x="-8" y="-18" width="16" height="27" fill="var(--icon-screen)"/>
       <circle cx="0" cy="13" r="1.8" fill="var(--icon-stroke)"/>`,
  server: `<rect x="-15" y="-24" width="30" height="42" rx="3" ${S}/>
       <line x1="-9" y1="-15" x2="9" y2="-15" ${L}/>
       <line x1="-9" y1="-8" x2="9" y2="-8" ${L}/>
       <line x1="-9" y1="-1" x2="9" y2="-1" ${L}/>
       <circle cx="8" cy="11" r="2.2" fill="#2e9d55"/>`,
  switch: `<rect x="-27" y="-12" width="54" height="22" rx="3" ${S}/>
       <path d="M-17 -5 H9 M4 -9 L9 -5 L4 -1" ${L}/>
       <path d="M17 3 H-9 M-4 -1 L-9 3 L-4 7" ${L}/>`,
  l3switch: `<rect x="-27" y="-14" width="54" height="26" rx="3" ${S}/>
       <path d="M-21 -6 H-1 M-5 -10 L-1 -6 L-5 -2" ${L}/>
       <path d="M-1 4 H-21 M-17 0 L-21 4 L-17 8" ${L}/>
       <rect x="4" y="-9" width="18" height="16" rx="2" fill="var(--icon-stroke)"/>
       <text x="13" y="3" text-anchor="middle" font-size="10" font-weight="700" fill="var(--icon-fill)">L3</text>`,
  hub: `<rect x="-27" y="-10" width="54" height="18" rx="3" ${S}/>
       <circle cx="-15" cy="-1" r="2" fill="var(--icon-stroke)"/>
       <circle cx="-5" cy="-1" r="2" fill="var(--icon-stroke)"/>
       <circle cx="5" cy="-1" r="2" fill="var(--icon-stroke)"/>
       <circle cx="15" cy="-1" r="2" fill="var(--icon-stroke)"/>`,
  ap: `<rect x="-20" y="0" width="40" height="13" rx="3" ${S}/>
       <line x1="-12" y1="0" x2="-15" y2="-11" ${L}/>
       <line x1="12" y1="0" x2="15" y2="-11" ${L}/>
       <path d="M-7 -12 A9 9 0 0 1 7 -12 M-4 -8 A5 5 0 0 1 4 -8" ${L}/>
       <circle cx="0" cy="-4" r="1.6" fill="var(--icon-stroke)"/>
       <circle cx="13" cy="6.5" r="2" fill="#2e9d55"/>`,
  router: `<path d="M-25 -6 V8 A25 8 0 0 0 25 8 V-6" ${S}/>
       <ellipse cx="0" cy="-6" rx="25" ry="8" ${S}/>
       <path d="M-12 -10 L-4 -7 M12 -2 L4 -5 M12 -10 L4 -7 M-12 -2 L-4 -5" ${L}/>`,
  internet: `<path d="M-19 13 A10 10 0 0 1 -21 -5 A12 12 0 0 1 -3 -16 A13 13 0 0 1 18 -9 A10 10 0 0 1 21 13 Z" ${S}/>
       <text x="0" y="6" text-anchor="middle" font-size="10" font-weight="700" fill="var(--icon-stroke)">WWW</text>`,
};

export function deviceIcon(t: DeviceType): string {
  return ICONS[t];
}

export const TOOL_ICONS = {
  select: `<path d="M-8 -14 L-8 12 L-1 5 L4 15 L8 13 L3 3 L12 3 Z" ${S}/>`,
  cable: `<path d="M-20 12 C -8 -22, 8 22, 20 -12" fill="none" stroke="var(--wire)" stroke-width="3" stroke-linecap="round"/>`,
  delete: `<path d="M-12 -10 H12 M-4 -10 V-14 H4 V-10 M-9 -10 L-7 14 H7 L9 -10" ${L}/>`,
  pdu: `<rect x="-15" y="-10" width="30" height="20" rx="2" fill="#d63384" stroke="#fff"/><path d="M-15 -10 L0 2 L15 -10" fill="none" stroke="#fff" stroke-width="2"/>`,
  pdu6: `<rect x="-15" y="-10" width="30" height="20" rx="2" fill="#6f42c1" stroke="#fff"/><path d="M-15 -10 L0 2 L15 -10" fill="none" stroke="#fff" stroke-width="2"/>
         <circle cx="12" cy="9" r="8" fill="#fff" stroke="#6f42c1" stroke-width="1.5"/><text x="12" y="13" text-anchor="middle" font-size="12" font-weight="700" fill="#6f42c1" font-family="sans-serif">6</text>`,
  new: `<path d="M-11 -17 H4 L11 -10 V15 H-11 Z" ${S}/><path d="M4 -17 V-10 H11" ${L}/>
        <path d="M0 -3 V9 M-6 3 H6" stroke="#2e9d55" stroke-width="2.5" stroke-linecap="round"/>`,
  open: `<path d="M-17 -12 H-5 L-1 -8 H15 V13 H-17 Z" ${S}/><path d="M-17 13 L-11 -2 H20 L15 13" ${S}/>`,
  save: `<rect x="-14" y="-15" width="28" height="29" rx="2" ${S}/>
         <rect x="-8" y="-15" width="14" height="9" fill="var(--icon-screen)" stroke="var(--icon-stroke)" stroke-width="1.5"/>
         <rect x="-9" y="2" width="18" height="10" fill="#fff" stroke="var(--icon-stroke)" stroke-width="1.5"/>`,
  example: `<path d="M0 -10 L-12 8 M0 -10 L12 8 M-12 8 H12" ${L}/>
         <circle cx="0" cy="-10" r="5" ${S}/><circle cx="-12" cy="8" r="5" ${S}/><circle cx="12" cy="8" r="5" ${S}/>`,
  settings: `<circle cx="0" cy="0" r="6" ${L}/>
         <path d="M0 -15 V-10 M0 10 V15 M-15 0 H-10 M10 0 H15 M-10.6 -10.6 L-7 -7 M7 7 L10.6 10.6 M10.6 -10.6 L7 -7 M-7 7 L-10.6 10.6" ${L} stroke-width="3"/>
         <circle cx="0" cy="0" r="10" ${L}/>`,
  help: `<circle cx="0" cy="0" r="14" ${S}/>
         <text x="0" y="6" text-anchor="middle" font-size="17" font-weight="700" fill="var(--icon-stroke)">?</text>`,
  undo: `<path d="M-6 -12 L-15 -4 L-6 4" ${L}/><path d="M-15 -4 H5 A10 10 0 0 1 5 16 H-4" ${L}/>`,
  redo: `<path d="M6 -12 L15 -4 L6 4" ${L}/><path d="M15 -4 H-5 A10 10 0 0 0 -5 16 H4" ${L}/>`,
  task: `<rect x="-13" y="-17" width="26" height="32" rx="3" ${S}/>
       <rect x="-6" y="-20" width="12" height="6" rx="2" fill="var(--icon-stroke)"/>
       <path d="M-8 -6 L-5 -3 L0 -9 M-8 5 L-5 8 L0 2" stroke="#2e9d55" stroke-width="2" fill="none" stroke-linecap="round"/>
       <path d="M3 -5 H9 M3 6 H9" ${L}/>`,
  ip: `<rect x="-17" y="-11" width="34" height="22" rx="3" ${S}/>
       <text x="0" y="5" text-anchor="middle" font-size="13" font-weight="700" fill="var(--icon-stroke)">IP</text>`,
  stp: `<rect x="-17" y="-11" width="34" height="22" rx="3" ${S}/>
       <text x="0" y="5" text-anchor="middle" font-size="10" font-weight="700" fill="var(--icon-stroke)">STP</text>`,
  ipv6: `<rect x="-17" y="-11" width="34" height="22" rx="3" ${S}/>
       <text x="0" y="5" text-anchor="middle" font-size="12" font-weight="700" fill="var(--icon-stroke)">v6</text>`,
  ports: `<line x1="-20" y1="6" x2="20" y2="6" stroke="var(--wire)" stroke-width="2"/>
       <circle cx="-14" cy="6" r="3" fill="var(--led)"/><circle cx="14" cy="6" r="3" fill="var(--led)"/>
       <text x="-12" y="-4" text-anchor="middle" font-size="10" fill="var(--icon-stroke)">Fa0</text>
       <text x="12" y="-4" text-anchor="middle" font-size="10" fill="var(--icon-stroke)">Gi0</text>`,
};
