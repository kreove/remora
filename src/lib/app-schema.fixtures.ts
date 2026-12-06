/** A small settings schema in the shape TrueNAS gives for catalog apps (trimmed from the real stable/plex and rustfs ones). */
import type { AppSchema } from './app-schema.ts';

export const schema: AppSchema = {
	groups: [{ name: 'Main' }, { name: 'Storage' }],
	questions: [
		{ variable: 'TZ', label: 'Timezone', group: 'Main', schema: { type: 'string', required: true, default: 'UTC', $ref: ['definitions/timezone'], enum: [{ value: 'Europe/Copenhagen', description: 'Copenhagen' }, { value: 'UTC', description: 'UTC' }] } },
		{ variable: 'admin_password', label: 'Admin password', group: 'Main', schema: { type: 'string', required: true, private: true, min_length: 8 } },
		{
			variable: 'network',
			label: 'Network',
			group: 'Main',
			schema: {
				type: 'dict',
				attrs: [
					{ variable: 'host_network', label: 'Host network', schema: { type: 'boolean', default: false } },
					{ variable: 'web_port', label: 'Web port', schema: { type: 'int', required: true, default: 8080, min: 1, max: 65535, show_if: [['host_network', '=', false]] } },
					{ variable: 'host_ip', label: 'Bind IP', schema: { type: 'string', required: true, default: '0.0.0.0', $ref: ['definitions/node_bind_ip'], enum: [{ value: '0.0.0.0', description: '0.0.0.0' }, { value: '10.0.0.5', description: '10.0.0.5' }] } }
				]
			}
		},
		{
			variable: 'run_as',
			label: 'Run as',
			group: 'Main',
			schema: {
				type: 'dict',
				attrs: [
					{ variable: 'custom', label: 'Custom user', schema: { type: 'boolean', default: false } },
					{ variable: 'user', label: 'User ID', schema: { type: 'int', required: true, default: 568, min: 0, show_if: [['custom', '=', true]] } }
				]
			}
		},
		{
			variable: 'storage',
			label: 'Storage',
			group: 'Storage',
			schema: {
				type: 'dict',
				attrs: [
					{
						variable: 'data',
						label: 'Data',
						schema: {
							type: 'dict',
							attrs: [
								{ variable: 'type', label: 'Type', schema: { type: 'string', required: true, default: 'ix_volume', enum: [{ value: 'host_path', description: 'Host path' }, { value: 'ix_volume', description: 'ixVolume' }] } },
								{
									variable: 'ix_volume_config',
									label: 'ixVolume',
									schema: { type: 'dict', show_if: [['type', '=', 'ix_volume']], $ref: ['normalize/ix_volume'], attrs: [{ variable: 'dataset_name', label: 'Dataset', schema: { type: 'string', required: true, hidden: true, default: 'data' } }] }
								},
								{
									variable: 'host_path_config',
									label: 'Host path',
									schema: {
										type: 'dict',
										show_if: [['type', '=', 'host_path']],
										attrs: [
											{ variable: 'acl_enable', label: 'Enable ACL', schema: { type: 'boolean', default: false } },
											{ variable: 'path', label: 'Path', schema: { type: 'hostpath', required: true, show_if: [['acl_enable', '=', false]] } }
										]
									}
								}
							]
						}
					}
				]
			}
		},
		{
			variable: 'env',
			label: 'Extra environment',
			group: 'Main',
			schema: {
				type: 'list',
				default: [],
				items: [{ variable: 'entry', label: 'Variable', schema: { type: 'dict', attrs: [{ variable: 'name', label: 'Name', schema: { type: 'string', required: true } }, { variable: 'value', label: 'Value', schema: { type: 'string' } }] } }]
			}
		}
	]
};
