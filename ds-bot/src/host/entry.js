// Modified for WeBots from DS Bot under Apache-2.0. See NOTICE.
// The host entry's name and required services, kept apart from the host's modules so
// the entry DSH loads (plugin.js) can declare them without importing any of them.
export const name = 'webots'
export const inject = ['llm', 'tools', 'systemPrompt', 'sessionController', 'sessions', 'sessionTitle', 'workspaceRegistry', 'connection']
