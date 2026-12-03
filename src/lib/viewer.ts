import { createContext } from 'svelte';

/** The signed-in user as the browser sees it. Null when sign-in is off. */
export interface Viewer {
	name: string;
	username: string;
	/** May make changes (member of the admin group). The server checks this again on every change. */
	isAdmin: boolean;
	groupsOverage: boolean;
}

export const [getViewer, setViewer] = createContext<Viewer | null>();
