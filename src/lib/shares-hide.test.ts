import { describe, expect, it } from 'vitest';
import { FILES_EXPORT_COMMENT, isFilesExport } from './shares-hide.ts';

describe('isFilesExport', () => {
	it('recognises the comment Remora writes, and only that', () => {
		expect(isFilesExport({ comment: FILES_EXPORT_COMMENT })).toBe(true);
		expect(isFilesExport({ comment: ` ${FILES_EXPORT_COMMENT} ` })).toBe(true);
		expect(isFilesExport({ comment: 'Remora Files page (read-only, cluster nodes only)' })).toBe(true);
		expect(isFilesExport({ comment: 'Remora Files page (read-write, cluster nodes only)' })).toBe(true);
		expect(isFilesExport({ comment: 'Remora: something else' })).toBe(false);
		expect(isFilesExport({ comment: 'my Remora Files page backup' })).toBe(false);
		expect(isFilesExport({ comment: 'backups' })).toBe(false);
		expect(isFilesExport({ comment: '' })).toBe(false);
		expect(isFilesExport({})).toBe(false);
		expect(isFilesExport({ comment: null })).toBe(false);
	});
});
