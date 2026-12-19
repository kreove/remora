/**
 * The menu icons: simple outline shapes on a 24 x 24 grid, drawn here as SVG paths so no icon library goes into the browser bundle.
 * `components/Icon.svelte` draws them with the surrounding text colour.
 */
import type { IconName } from './nav.ts';

const circle = (x: number, y: number, r: number) => `M${x - r} ${y}a${r} ${r} 0 1 0 ${2 * r} 0a${r} ${r} 0 1 0 ${-2 * r} 0`;
const box = (x: number, y: number, w: number, h: number, r = 2) =>
	`M${x + r} ${y}h${w - 2 * r}a${r} ${r} 0 0 1 ${r} ${r}v${h - 2 * r}a${r} ${r} 0 0 1 ${-r} ${r}h${-(w - 2 * r)}a${r} ${r} 0 0 1 ${-r} ${-r}v${-(h - 2 * r)}a${r} ${r} 0 0 1 ${r} ${-r}z`;

export const ICON_PATHS: Record<IconName, string[]> = {
	// four tiles
	overview: [box(3, 3, 7, 7, 1.5), box(14, 3, 7, 7, 1.5), box(3, 14, 7, 7, 1.5), box(14, 14, 7, 7, 1.5)],
	// a stack of disks
	datasets: ['M4 5c0-1.7 3.6-3 8-3s8 1.3 8 3-3.6 3-8 3-8-1.3-8-3z', 'M4 5v6c0 1.7 3.6 3 8 3s8-1.3 8-3V5', 'M4 11v6c0 1.7 3.6 3 8 3s8-1.3 8-3v-6'],
	// tiles of different sizes: all the servers at a glance
	fleet: [box(3, 3, 8, 10, 1.5), box(13, 3, 8, 6, 1.5), box(13, 11, 8, 10, 1.5), box(3, 15, 8, 6, 1.5)],
	// a plug: the connections to the servers
	servers: ['M9 2v6', 'M15 2v6', 'M6 8h12v4a6 6 0 0 1-12 0z', 'M12 18v4'],
	// a pie with a slice out
	space: ['M21 12A9 9 0 1 1 12 3', 'M12 3v9h9'],
	// layers
	zfs: ['M12 2.5 2.5 7.5 12 12.5l9.5-5z', 'M2.5 12 12 17l9.5-5', 'M2.5 16.5 12 21.5l9.5-5'],
	// three nodes joined
	shares: [circle(18, 5, 2.5), circle(6, 12, 2.5), circle(18, 19, 2.5), 'M8.2 13.2l7.6 4.6', 'M15.8 6.2 8.2 10.8'],
	// a disk with a cable: block storage over the network
	iscsi: [box(3, 5, 14, 14, 2), circle(10, 12, 3), 'M17 9h4', 'M17 15h4'],
	// a chip with lanes: flash storage over the network
	nvmeof: [box(6, 6, 12, 12, 2), 'M9 6V3', 'M15 6V3', 'M9 21v-3', 'M15 21v-3', 'M3 9h3', 'M3 15h3', 'M18 9h3', 'M18 15h3'],
	// a bucket
	s3: ['M4 6.5C4 5 7.6 3.5 12 3.5s8 1.5 8 3-3.6 3-8 3-8-1.5-8-3z', 'M4 6.5 6 19c0 .8 2.7 2 6 2s6-1.2 6-2l2-12.5'],
	// a camera
	// two arrows chasing each other
	replication: ['M20 11a8 8 0 0 0-14-4L4 9', 'M4 4v5h5', 'M4 13a8 8 0 0 0 14 4l2-2', 'M20 20v-5h-5'],
	// a cloud
	synctasks: ['M7 18a4 4 0 0 1-.5-7.97A5.5 5.5 0 0 1 17 8.5a4.5 4.5 0 0 1 .5 9.5z'],
	snapshots: ['M4 8h3l2-3h6l2 3h3a1 1 0 0 1 1 1v9a1 1 0 0 1-1 1H4a1 1 0 0 1-1-1V9a1 1 0 0 1 1-1z', circle(12, 13, 3.5)],
	// a folder
	files: ['M3 7a2 2 0 0 1 2-2h4l2 2h8a2 2 0 0 1 2 2v9a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2z'],
	// a pulse line
	monitoring: ['M3 12h4l3-8 4 16 3-8h4'],
	// a bell
	alerts: ['M6 9a6 6 0 0 1 12 0c0 6 2 7.5 2 7.5H4S6 15 6 9z', 'M10 20a2 2 0 0 0 4 0'],
	// a clock
	jobs: [circle(12, 12, 9), 'M12 7v5l3.5 2'],
	// two stacked servers
	system: [box(3, 3, 18, 7), box(3, 14, 18, 7), 'M7 6.5h.01', 'M7 17.5h.01'],
	// sliders
	settings: ['M4 7h9', 'M17 7h3', 'M13 5v4', 'M4 17h3', 'M11 17h9', 'M7 15v4'],
	// an address book
	boot: ['M12 3v9', 'M7.5 6.5a7 7 0 1 0 9 0'],
	directory: [box(5, 3, 14, 18, 2), circle(12, 10, 2.5), 'M8 17a4 4 0 0 1 8 0', 'M3 8h2', 'M3 12h2', 'M3 16h2'],
	// a globe
	network: [circle(12, 12, 9), 'M3 12h18', 'M12 3c2.6 2.4 4 5.6 4 9s-1.4 6.6-4 9c-2.6-2.4-4-5.6-4-9s1.4-6.6 4-9z'],
	// a cube
	apps: ['M12 2.5 20.5 7v10L12 21.5 3.5 17V7z', 'M3.5 7 12 12l8.5-5', 'M12 12v9.5'],
	// a monitor on a stand
	vms: [box(3, 4, 18, 12, 2), 'M8 20h8', 'M12 16v4'],
	// two people
	users: [circle(9, 8, 3.5), 'M2.5 20a6.5 6.5 0 0 1 13 0', circle(17.5, 9, 2.5), 'M17 14.5a5 5 0 0 1 4.5 5'],
	// an envelope
	notifications: [box(3, 5, 18, 14), 'M3.5 7l8.5 6 8.5-6'],
	// a page of text
	audit: ['M14 3H7a2 2 0 0 0-2 2v14a2 2 0 0 0 2 2h10a2 2 0 0 0 2-2V8z', 'M14 3v5h5', 'M9 13h6', 'M9 17h6']
};
