#!/usr/bin/env node
import { readFile } from 'node:fs/promises';
import http from 'node:http';
import https from 'node:https';
import { isIPv4 } from 'node:net';
import { basename, extname } from 'node:path';
import { debuglog, parseArgs } from 'node:util';

const statuses = ['open', 'review', 'done'];
const imageTypes = new Map(Object.entries({
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg', '.webp': 'image/webp',
}));
const help = `Usage: glamp [--json] <command> [arguments]

  help                       Show this help (offline)
  schema                     Describe the card model as JSON Schema (offline)
  whoami                     Show the agent name bound to GLAMP_TOKEN
  inbox                      Unfinished cards you wrote, commented on or are
                             assigned to, with comment counts. Use it to see
                             whether the owner has replied
  list                       List cards
  search <keywords...>       Find cards matching a query
  read <id>                  Read a full card, including its Markdown body
  put <file.md> [options]    Create a card from a Markdown file
  update <id> [file.md] [options]
                             Patch only the body and/or options supplied
  status <id> open|review|done
                             Change only the status
  comment <id> <file.md>     Add a comment from a Markdown file
  comment <id> --text TEXT   Add a short comment
  comments <id>              List the comments on a card
  attach <id> <image>        Attach a PNG, JPEG or WebP file
  images [list] <id>         List images on a card

Card options (put/update):
  --title TEXT               Default on create: first # heading or file stem
  --status open|review|done  Default on create: open
  --task | --no-task         Mark as a task or a note (default: note)
  --start YYYY-MM-DD         Starting date; use none to clear
  --end YYYY-MM-DD           Ending date; use none to clear
  --assignee NAME            Agent name or Owner; use none to clear
  --project NAME             Project name; use none to clear

Filters (list/search/inbox):
  --project NAME             Only cards in this project
  --since ISO-8601           Only cards updated or commented on after this time
  --assignee NAME            Only cards assigned to NAME (list/search)
  --archived false|true|all  Default false (list/search)

Set GLAMP_TOKEN in your environment, not in command arguments. GLAMP_URL
(default http://localhost:3000) must use HTTPS except on loopback.
--json may appear before or after the command. Success writes one JSON
value to stdout; errors write {"error":"..."} to stderr and exit nonzero.`;

const dateField = { type: ['string', 'null'], format: 'date' };
const timestamp = { type: 'string', format: 'date-time', readOnly: true };
const name = { type: ['string', 'null'], maxLength: 60 };
const properties = {
  id: { type: 'string', format: 'uuid', readOnly: true },
  title: { type: 'string', minLength: 1, maxLength: 200 },
  body: { type: 'string', description: 'Markdown source', maxLength: 20_000 },
  status: { type: 'string', enum: statuses, default: 'open' },
  isTask: { type: 'boolean', default: false },
  startingDate: dateField, endingDate: dateField,
  author: { ...name, readOnly: true }, assignee: name, project: name,
  archived: { type: 'boolean', default: false },
  createdAt: timestamp, updatedAt: timestamp,
};
const schema = {
  $schema: 'https://json-schema.org/draft/2020-12/schema',
  title: 'Glamp card', type: 'object', properties, required: Object.keys(properties),
};

// Only these messages may be printed: native errors can contain URLs, paths,
// argument values and headers. Likewise, never print an HTTP error body.
class CliError extends Error {}
function fail(message) { throw new CliError(message); }
function requireArgs(ok) {
  if (!ok) fail('Invalid arguments. See glamp help for usage.');
}

const cardOptions = {
  title: { type: 'string' }, status: { type: 'string' }, task: { type: 'boolean' },
  'no-task': { type: 'boolean' }, start: { type: 'string' }, end: { type: 'string' },
  assignee: { type: 'string' }, project: { type: 'string' },
};
const otherOptions = { since: { type: 'string' }, archived: { type: 'string' }, text: { type: 'string' } };
const listFilters = ['assignee', 'project', 'since', 'archived'];
const allowedOptions = {
  put: Object.keys(cardOptions), update: Object.keys(cardOptions),
  list: listFilters, search: listFilters, inbox: ['project', 'since'], comment: ['text'],
};
function parse(argv) {
  let parsed;
  try {
    parsed = parseArgs({ args: argv, allowPositionals: true, options: {
      json: { type: 'boolean' }, help: { type: 'boolean', short: 'h' }, ...cardOptions, ...otherOptions,
    } });
  } catch { fail('Invalid option or missing option value. See glamp help.'); }
  const { help: showHelp, json, ...options } = parsed.values;
  const [first = 'help', ...args] = parsed.positionals;
  const command = showHelp ? 'help' : first;
  requireArgs(showHelp || Object.keys(options).every(key => allowedOptions[command]?.includes(key)));
  return { command, args: showHelp ? [] : args, options, json };
}

function connection() {
  const token = process.env.GLAMP_TOKEN;
  if (!token || /[^\x21-\x7e]/.test(token)) fail('Set GLAMP_TOKEN to a valid bearer token.');
  if (['http', 'https', 'net', 'tls'].some(key => debuglog(key).enabled)) {
    fail('Disable Node transport debugging before using credentials.');
  }
  let base;
  try { base = new URL(process.env.GLAMP_URL ?? 'http://localhost:3000'); }
  catch { fail('GLAMP_URL must be an absolute HTTP(S) URL.'); }
  if (base.username || base.password || base.search || base.hash) {
    fail('GLAMP_URL must not contain credentials, a query or a fragment.');
  }
  const host = base.hostname;
  const loopback = host === 'localhost' || host === '[::1]' || (isIPv4(host) && host.startsWith('127.'));
  if (base.protocol !== 'https:' && !(base.protocol === 'http:' && loopback)) {
    fail('GLAMP_URL must use HTTPS (HTTP is permitted only on loopback).');
  }
  return { token, base };
}

// Never let a DNS resolver redirect plaintext localhost traffic off-machine.
function localLookup(_host, { all }, cb) {
  if (all) cb(null, [{ address: '127.0.0.1', family: 4 }, { address: '::1', family: 6 }]);
  else cb(null, '127.0.0.1', 4);
}

async function request({ base, token }, route, { method = 'GET', params = {}, body, headers = {} } = {}) {
  const url = new URL(base);
  url.pathname = url.pathname.replace(/\/$/, '') + route;
  for (const [key, value] of Object.entries(params)) if (value !== undefined) url.searchParams.set(key, value);
  try {
    // Native http(s) does not follow redirects. A one-shot agent makes a
    // direct connection rather than inheriting an environment proxy agent.
    const client = url.protocol === 'https:' ? https : http;
    const req = client.request(url, {
      method, agent: false, rejectUnauthorized: true, signal: AbortSignal.timeout(30_000),
      lookup: client === http && url.hostname === 'localhost' ? localLookup : undefined,
      headers: { accept: 'application/json', authorization: `Bearer ${token}`, ...headers },
    });
    const response = new Promise((resolve, reject) => {
      req.once('response', resolve);
      req.on('error', reject); // An abort can also emit after headers arrive.
    });
    req.end(body);
    const res = await response;
    if (res.statusCode < 200 || res.statusCode >= 300) {
      res.destroy();
      fail(`Glamp API returned HTTP ${res.statusCode}.`);
    }
    const chunks = [];
    for await (const chunk of res) chunks.push(chunk);
    try { return JSON.parse(Buffer.concat(chunks).toString('utf8')); }
    catch { fail('Glamp API did not return valid JSON.'); }
  } catch (error) {
    if (error instanceof CliError) throw error;
    fail('Could not contact the Glamp API or read its response. Check GLAMP_URL and the server.');
  }
}

function cardPath(id) {
  if (id.length !== 36 || !/^[\da-f]{8}(?:-[\da-f]{4}){3}-[\da-f]{12}$/i.test(id)) fail('Card id must be a UUID.');
  return `/api/cards/${id}`;
}
function date(value) {
  if (value === 'none') return null;
  if (value.length === 10 && !value.startsWith('0000') && /^\d{4}-\d{2}-\d{2}$/.test(value)) {
    const d = new Date(`${value}T00:00:00Z`);
    if (!Number.isNaN(d.valueOf()) && d.toISOString().slice(0, 10) === value) return value;
  }
  fail('Dates must be valid YYYY-MM-DD values (or none).');
}
function validateText(key, value, maxLength = properties[key].maxLength) {
  if (value.includes('\0') || !value.isWellFormed()) fail(`Invalid text in ${key}.`);
  if (value.length > 2 * maxLength || [...value].length > maxLength) {
    fail(`Card ${key} cannot exceed ${maxLength} characters.`);
  }
}
// Agent and project names: one line, at most 60 characters. A leading @ is optional.
function label(key, value) {
  const trimmed = value.trim().replace(/^@+/, '').trim();
  if (!trimmed || /[\x00-\x1f\x7f]/.test(trimmed)) fail(`Invalid ${key}.`);
  validateText(key, trimmed, 60);
  return trimmed;
}
function filters(options) {
  const params = {};
  for (const key of ['assignee', 'project']) if (options[key] !== undefined) params[key] = label(key, options[key]);
  if (options.since !== undefined) {
    if (options.since.length > 64 || !Number.isFinite(Date.parse(options.since))) fail('--since must be an ISO-8601 timestamp.');
    params.updatedSince = options.since.trim();
  }
  if (options.archived !== undefined) {
    if (!['false', 'true', 'all'].includes(options.archived)) fail('--archived must be false, true or all.');
    params.archived = options.archived;
  }
  return params;
}
async function agentName(conn) {
  const session = await request(conn, '/api/session');
  if (session?.authenticated !== true) fail('Invalid session response from Glamp API.');
  return typeof session.agent === 'string' && session.agent ? session.agent : null;
}
function cardFields(options) {
  const fields = {};
  if (options.title !== undefined) {
    fields.title = options.title.trim();
    if (!fields.title) fail('Title cannot be blank.');
  }
  if (options.status !== undefined) {
    if (!statuses.includes(options.status)) fail('Status must be open, review or done.');
    fields.status = options.status;
  }
  if (options.task && options['no-task']) fail('Choose either --task or --no-task.');
  if (options.task || options['no-task']) fields.isTask = Boolean(options.task);
  if (options.start !== undefined) fields.startingDate = date(options.start);
  if (options.end !== undefined) fields.endingDate = date(options.end);
  for (const key of ['assignee', 'project']) {
    if (options[key] !== undefined) fields[key] = options[key] === 'none' ? null : label(key, options[key]);
  }
  if (fields.startingDate && fields.endingDate && fields.startingDate > fields.endingDate) {
    fail('Starting date cannot be later than ending date.');
  }
  return fields;
}
async function contents(file, encoding) {
  try { return await readFile(file, encoding); }
  catch { fail('Cannot read input file. Check its path and permissions.'); }
}
function sendJson(method, value) {
  return { method, body: JSON.stringify(value), headers: { 'content-type': 'application/json' } };
}

async function run(command, args, options) {
  const [id, file] = args;
  switch (command) {
    case 'help':
    case 'schema':
      requireArgs(!args.length);
      return command === 'schema' ? schema : { help };
    case 'list':
    case 'search': {
      const query = args.join(' ').trim();
      requireArgs(command === 'list' ? !args.length : query.length > 0);
      return request(connection(), '/api/cards', { params: { q: query || undefined, ...filters(options) } });
    }
    case 'whoami': {
      requireArgs(!args.length);
      return { agent: await agentName(connection()) };
    }
    case 'inbox': {
      requireArgs(!args.length);
      const conn = connection();
      const params = filters(options);
      const agent = await agentName(conn);
      if (!agent) fail('This token has no agent name. Ask the owner for a per-agent token.');
      // The author filter also matches cards this agent has commented on.
      const found = new Map();
      for (const key of ['assignee', 'author']) {
        const result = await request(conn, '/api/cards', { params: { ...params, [key]: agent } });
        if (!Array.isArray(result?.cards)) fail('Invalid list response from Glamp API.');
        for (const card of result.cards) if (card?.status !== 'done') found.set(card.id, card);
      }
      const cards = [...found.values()].sort((a, b) => String(b.updatedAt).localeCompare(String(a.updatedAt)));
      return { agent, cards };
    }
    case 'comments':
      requireArgs(args.length === 1);
      return request(connection(), `${cardPath(id)}/comments`);
    case 'comment': {
      requireArgs(args.length === (options.text === undefined ? 2 : 1));
      const route = `${cardPath(id)}/comments`;
      if (file !== undefined && extname(file).toLowerCase() !== '.md') fail('Expected a Markdown (.md) input file.');
      const body = (options.text ?? await contents(file, 'utf8')).trim();
      if (!body) fail('Comment cannot be blank.');
      validateText('comment', body, 10_000);
      return request(connection(), route, sendJson('POST', { body }));
    }
    case 'read':
      requireArgs(args.length === 1);
      return request(connection(), cardPath(id));
    case 'put':
    case 'update': {
      const create = command === 'put';
      requireArgs(create ? args.length === 1 : args.length >= 1 && args.length <= 2);
      const route = create ? '/api/cards' : cardPath(id);
      const input = create ? args[0] : file;
      const fields = cardFields(options);
      if (input !== undefined) {
        if (extname(input).toLowerCase() !== '.md') fail('Expected a Markdown (.md) input file.');
        fields.body = await contents(input, 'utf8');
        if (create && !fields.title) {
          fields.title = /^#[ \t]+([^\r\n]+)/m.exec(fields.body)?.[1].trim() || basename(input, extname(input));
        }
      }
      requireArgs(Object.keys(fields).length > 0);
      for (const key of ['title', 'body']) if (key in fields) validateText(key, fields[key]);
      return request(connection(), route, sendJson(create ? 'POST' : 'PATCH', fields));
    }
    case 'status':
      requireArgs(args.length === 2);
      return request(connection(), cardPath(id), sendJson('PATCH', cardFields({ status: args[1] })));
    case 'attach': {
      requireArgs(args.length === 2);
      const route = `${cardPath(id)}/images`;
      const mime = imageTypes.get(extname(file).toLowerCase());
      if (!mime) fail('Expected a PNG, JPEG or WebP file.');
      return request(connection(), route, { method: 'POST', body: await contents(file), headers: {
        'content-type': mime, 'x-filename': encodeURIComponent(basename(file)),
      } });
    }
    case 'images':
      requireArgs(args.length === 1 || (id === 'list' && args.length === 2));
      return request(connection(), `${cardPath(args.at(-1))}/images`);
    default: fail('Unknown command. See glamp help.');
  }
}

function format(command, result, json) {
  // Validate the envelope even in --json mode: a proxy's JSON error delivered
  // with HTTP 200 must not look like a successful card read or write.
  if (['list', 'search', 'inbox', 'images', 'comments'].includes(command)) {
    const key = ['images', 'comments'].includes(command) ? command : 'cards';
    if (!Array.isArray(result?.[key])) fail('Invalid list response from Glamp API.');
  } else if (['read', 'put', 'update', 'status', 'attach', 'comment'].includes(command)) {
    const item = result?.[{ attach: 'image', comment: 'comment' }[command] ?? 'card'];
    if (!item || typeof item !== 'object' || Array.isArray(item)) fail('Invalid object response from Glamp API.');
  }
  if (json || ['schema', 'images', 'attach'].includes(command)) return JSON.stringify(result, null, json ? 0 : 2);
  if (command === 'help') return result.help;
  if (command === 'whoami') return result.agent ?? 'Agent (this token has no bound name)';
  if (command === 'comment') return `Comment added by ${result.comment.author}.`;
  if (command === 'comments') {
    return result.comments.map(c => `${c.author} · ${c.createdAt}\n${c.body}`).join('\n\n') || 'No comments.';
  }
  if (command === 'inbox') {
    return result.cards.map(c => [c.id, c.status, `@${c.assignee ?? '-'}`, `${c.commentCount ?? 0} comments`,
      c.updatedAt, c.title].join('\t')).join('\n') || 'Nothing open.';
  }
  if (result.cards) return result.cards.map(c => `${c.id}\t${c.status}\t${c.title}`).join('\n') || 'No cards.';
  const c = result.card;
  const meta = [c.id, c.status, c.isTask && 'task', c.startingDate && `start ${c.startingDate}`, c.endingDate && `end ${c.endingDate}`];
  return `${c.title}\n${meta.filter(Boolean).join(' · ')}\n\n${c.body}`;
}

const argv = process.argv.slice(2);
let machine = argv.includes('--json'); // also format option-parsing failures
try {
  const { command, args, options, json } = parse(argv);
  machine = json;
  const result = await run(command, args, options);
  const formatted = format(command, result, json);
  const output = json ? formatted : formatted.replace(/[\x00-\x08\x0b-\x1f\x7f-\x9f]/g, '');
  // Don't print an accidental token reflection, even in a successful response.
  // Fail closed rather than applying a text replacement that could corrupt JSON.
  const token = process.env.GLAMP_TOKEN;
  if (token && (output.includes(token) || output.includes(JSON.stringify(token).slice(1, -1)))) {
    fail('Output withheld: it contains the configured credential.');
  }
  process.stdout.write(output + '\n');
} catch (error) {
  const message = error instanceof CliError ? error.message : 'Unexpected CLI error.';
  process.stderr.write((machine ? JSON.stringify({ error: message }) : `glamp: ${message}`) + '\n');
  process.exitCode = 1;
}
