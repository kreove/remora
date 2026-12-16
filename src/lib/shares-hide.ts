/** The comment Remora puts on the read-only NFS exports it makes for the Files page. */
export const FILES_EXPORT_COMMENT = 'Remora: read-only export for the Files page';

/**
 * How the Shares page recognises the exports made for Remora's Files page (so they can be hidden): the comment Remora writes today, and the wording the first ones were given
 * ("Remora Files page (read-only, cluster nodes only)", and the read-write one for the scratch dataset). Nothing but this comment tells them from a person's own shares.
 */
export const isFilesExport = (share: { comment?: unknown }): boolean => {
	if (typeof share.comment !== 'string') return false;
	const c = share.comment.trim();
	return c === FILES_EXPORT_COMMENT || c.startsWith('Remora Files page');
};
