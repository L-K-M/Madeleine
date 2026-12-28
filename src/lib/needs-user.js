/** Trouble that time won't fix. It's still checked now and then: the fix may happen on the server. */
export const NEEDS_USER = new Set(['no-server', 'auth', 'read-only', 'proxy', 'not-nogon', 'certificate', 'https-only', 'scheme', 'wrong-host', 'permission', 'invalid']);
