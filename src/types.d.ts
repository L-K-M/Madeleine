// Shapes shared by the background, the popup and the settings page. Types only: nothing here ships.

interface Uint8Array<TArrayBuffer extends ArrayBufferLike> { toBase64(): string }

/** Why a page isn't in Nogon yet, or why the server can't be used. Texts are in src/lib/errors.js. */
type Code =
  | 'no-server' | 'offline' | 'refused' | 'unknown-host' | 'timeout' | 'broken' | 'network' | 'certificate'
  | 'https-only' | 'scheme' | 'wrong-host' | 'proxy' | 'gateway' | 'busy' | 'auth' | 'read-only' | 'not-nogon' | 'permission' | 'server-error'
  | 'slow' | 'stuck' | 'too-large' | 'invalid' | 'sensitive' | 'rule' | 'pdf-gone' | 'lost' | 'storage' | 'internal';

interface Header { name: string; value: string }

/** One of the ways to Nogon. */
interface Address {
  /** Ends with a slash. */
  base: string;
  /** What was typed, as long as Nogon hasn't been found there. Until then `base` is a guess. */
  typed?: string;
  /** The host to ask for there, if Nogon only accepts the one in its own configuration. */
  host?: string;
}

interface Settings {
  /** Ways to the same server, the preferred one first. None until Nogon has been set up. */
  addresses: Address[];
  token: string;
  headers: Header[];
  /** Save pages without being asked. */
  auto: boolean;
  /** Seconds a page has to be on screen before it's saved. */
  delay: number;
  pdfs: boolean;
  searches: boolean;
  /** Label for new pages. */
  label: string;
}

/** What the server said about itself when it was last asked. */
interface ServerInfo {
  version: string;
  authMode: string;
  baseUrl: string;
  limit: number;
  history: boolean;
  rules: { allow: string[]; skip: string[] } | null;
  rulesAt: number;
}

type Kind = 'page' | 'pdf' | 'search';

/** Something waiting to reach Nogon. Its content is stored separately under the same id. */
interface Item {
  id: string;
  kind: Kind;
  url: string;
  title: string;
  /** Chosen for this page. Without one, Nogon keeps the label it has, and new pages get the one from the settings. */
  label?: string;
  /** First seen, in ms. Becomes the date in Nogon. */
  added: number;
  /** When this content was taken, in ms. */
  at: number;
  /** Asked for by the user: goes first, and rules don't apply. */
  manual: boolean;
  hash: string;
  /** Characters of text, or bytes of a PDF. */
  length: number;
  /** Bytes to send, and bytes on disk. */
  size: number;
  stored: number;
  /** 0 as captured, 1 without pictures, 2 text only. */
  level: 0 | 1 | 2;
  /** Times this very item was refused. Trouble with the connection doesn't count. */
  tries: number;
  /** Not to be sent before this time, in ms: after a failure, or because Nogon has just got an earlier version. */
  next: number;
  failed: boolean;
  code?: Code;
  detail?: string;
}

/** An item on its way. */
interface Sending {
  id: string;
  kind: Kind;
  url: string;
  title: string;
  manual: boolean;
  stage: 'upload' | 'answer';
  sent: number;
  total: number;
  since: number;
}

interface Link {
  /** 'unknown' until something was sent or asked. */
  state: 'unknown' | 'ok' | 'checking' | 'down';
  code?: Code;
  detail?: string;
  since: number;
  tries: number;
  next: number;
  /** The address in use. */
  base: string;
}

/** How a finished or refused page ended. */
interface Outcome {
  url: string;
  title: string;
  kind: Kind;
  at: number;
  code?: Code;
  detail?: string;
  level: 0 | 1 | 2;
  manual: boolean;
}

/** What the popup and the settings page draw from. Kept in storage.session. */
interface Status {
  link: Link;
  sending: Sending[];
  /** `updates` are among them, but come last: later versions of what Nogon has, waiting only for their time. */
  waiting: { count: number; updates: number; stored: number; items: Item[] };
  failed: { count: number; items: Item[] };
  /** Pages that had to go because too many were waiting. */
  dropped: number;
  /** Firefox couldn't write to disk. */
  unsaved: boolean;
  /** Whether Firefox lets the extension see websites. The user can take that back. */
  allowed: boolean;
}

/** What is known about the page in a tab. */
interface TabState {
  /** Address in the tab. */
  url: string;
  /** Address it's stored under. */
  key: string;
  title: string;
  kind: 'page' | 'pdf' | 'other';
  /** Why it won't be saved by itself. `kind`: a document nothing is read from, such as an image on its own. */
  skip: '' | 'off' | 'rule' | 'error-page' | 'nogon' | 'no-server' | 'pdf-off' | 'empty' | 'kind';
  /** The content type of a document of another kind. */
  type?: string;
  status: number;
  /** A PDF is being read from Firefox. */
  reading?: boolean;
}

interface SavedPage {
  /** When Nogon confirmed it, and when that content was taken. */
  at: number;
  taken: number;
  hash: string;
  length: number;
  level: 0 | 1 | 2;
  label?: string;
}

/** Answer of the server or of the attempt to reach it. */
interface Answer {
  ok: boolean;
  code?: Code;
  detail?: string;
  status: number;
  /** Whether an answer had begun when the connection was cut. */
  heard?: boolean;
  /** The most the server takes, if it said so. */
  limit?: number;
  json?: any;
  /** Where the answer came from, after redirects. */
  url?: string;
  /** Turned away without a word. */
  blank?: boolean;
}

/** What it takes to be let in at an address. */
type Access = Pick<Settings, 'token' | 'headers'> & Pick<Address, 'host'>;
