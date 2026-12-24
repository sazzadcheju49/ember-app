#!/usr/bin/env node
import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const __filename = fileURLToPath(import.meta.url);
const __dirname = path.dirname(__filename);
const ROOT = path.resolve(__dirname, '..');

const VALID_TYPES = new Set([
  'idea', 'quote', 'fact', 'story', 'news', 'history', 'challenge', 'reflection'
]);
const VALID_LANGS = new Set(['en', 'bn']);
const VALID_MODES = new Set(['generated', 'curated']);
const ERA_REGEX = /\d{3,4}|BC|AD|BCE|CE|century/i;
const ESCAPED_BANGLA_REGEX = /\\u09[89a-f][0-9a-f]/i;

const DEFAULT_CURATED_TOPICS = new Set(['quotes', 'facts', 'growth']);
const PROTECTED_BOOKS = new Set([
  'books/meditations-en.json',
  'books/meditations-bn.json'
]);

const errors = [];
const warnings = [];
const infos = [];
const globalIds = new Map(); // id -> relative file path

function toPosix(relPath) {
  return relPath.split(path.sep).join('/');
}

function parseArgs(argv) {
  return {
    dry: argv.includes('--dry'),
    noGitCheck: argv.includes('--no-git-check')
  };
}

function addError(file, msg) {
  errors.push(`[ERROR] ${file}: ${msg}`);
}

function addWarning(file, msg) {
  warnings.push(`[WARN]  ${file}: ${msg}`);
}

function addInfo(msg) {
  infos.push(`[INFO]  ${msg}`);
}

function listJsonFiles(dirName) {
  const full = path.join(ROOT, dirName);
  if (!fs.existsSync(full)) return [];
  const results = [];
  const entries = fs.readdirSync(full, { withFileTypes: true });
  for (const entry of entries) {
    if (entry.isDirectory()) {
      const subDir = path.join(full, entry.name);
      for (const sub of fs.readdirSync(subDir, { withFileTypes: true })) {
        if (sub.isFile() && sub.name.toLowerCase().endsWith('.json')) {
          results.push(path.join(dirName, entry.name, sub.name));
        }
      }
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.json')) {
      results.push(path.join(dirName, entry.name));
    }
  }
  return results.sort();
}

function readJsonFile(relPath) {
  const full = path.join(ROOT, relPath);
  let raw;
  try {
    raw = fs.readFileSync(full, 'utf8');
  } catch (err) {
    addError(relPath, `Could not read file (${err.message}).`);
    return null;
  }

  if (ESCAPED_BANGLA_REGEX.test(raw)) {
    addError(relPath, 'Contains escaped Bangla Unicode (\\u09xx). Write UTF-8 Bangla characters directly.');
  }

  try {
    return JSON.parse(raw);
  } catch (err) {
    addError(relPath, `Invalid JSON (${err.message}). Fix syntax before running Ember.`);
    return null;
  }
}

function canonicalString(val) {
  if (val === null || typeof val !== 'object') return JSON.stringify(val);
  if (Array.isArray(val)) return `[${val.map(canonicalString).join(',')}]`;
  const keys = Object.keys(val).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalString(val[k])}`).join(',')}}`;
}

function isGitAvailable() {
  try {
    execFileSync('git', ['rev-parse', '--is-inside-work-tree'], {
      cwd: ROOT,
      stdio: 'ignore'
    });
    return true;
  } catch {
    return false;
  }
}

function readGitHeadJson(relPath) {
  const posix = toPosix(relPath);
  try {
    const raw = execFileSync('git', ['show', `HEAD:${posix}`], {
      cwd: ROOT,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
      maxBuffer: 25 * 1024 * 1024
    });
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function loadTopicModes() {
  const modes = new Map();
  for (const t of DEFAULT_CURATED_TOPICS) modes.set(t, 'curated');

  const cfgPath = 'pipeline/sources.json';
  const full = path.join(ROOT, cfgPath);
  if (!fs.existsSync(full)) {
    addInfo('pipeline/sources.json not found yet; using default curated topics (quotes, facts, growth).');
    return modes;
  }

  const cfg = readJsonFile(cfgPath);
  if (!cfg || typeof cfg !== 'object') return modes;

  const topicModes = cfg.topicModes || cfg.modes || null;
  if (topicModes && typeof topicModes === 'object' && !Array.isArray(topicModes)) {
    for (const [topic, mode] of Object.entries(topicModes)) {
      if (!VALID_MODES.has(mode)) {
        addError(cfgPath, `Invalid mode "${mode}" for topic "${topic}". Must be "generated" or "curated".`);
      } else {
        modes.set(topic, mode);
      }
    }
  } else if (Array.isArray(cfg.topics)) {
    for (const entry of cfg.topics) {
      if (!entry || typeof entry !== 'object' || !entry.topic) continue;
      if (!VALID_MODES.has(entry.mode)) {
        addError(cfgPath, `Invalid mode "${entry.mode}" for topic "${entry.topic}". Must be "generated" or "curated".`);
      } else {
        modes.set(entry.topic, entry.mode);
      }
    }
  } else {
    addWarning(cfgPath, 'No "topicModes" map found. Give every topic file "mode": "generated" or "curated".');
  }

  if (Array.isArray(cfg.sources)) {
    for (const src of cfg.sources) {
      if (src && src.topic && src.mode !== undefined && !VALID_MODES.has(src.mode)) {
        addError(cfgPath, `Source "${src.id || src.url || src.topic}" has invalid mode "${src.mode}".`);
      }
    }
  }

  return modes;
}

function validateCard(relPath, card, label) {
  if (!card || typeof card !== 'object' || Array.isArray(card)) {
    addError(relPath, `${label}: Card must be an object.`);
    return;
  }

  if (typeof card.id !== 'string' || !card.id.trim()) {
    addError(relPath, `${label}: Missing or invalid "id" (must be a non-empty stable string).`);
  } else {
    const prev = globalIds.get(card.id);
    if (prev) {
      addError(relPath, `${label}: Duplicate card id "${card.id}" (already used in ${prev}).`);
    } else {
      globalIds.set(card.id, relPath);
    }
  }

  if (!VALID_TYPES.has(card.type)) {
    addError(relPath, `${label}: Invalid "type" ("${card.type}"). Allowed: ${Array.from(VALID_TYPES).join(', ')}.`);
  }

  if (typeof card.topic !== 'string' || !card.topic.trim()) {
    addError(relPath, `${label}: Missing or empty "topic".`);
  }

  if (!VALID_LANGS.has(card.language)) {
    addError(relPath, `${label}: Invalid "language" ("${card.language}"). Must be "en" or "bn".`);
  }

  if (!Array.isArray(card.tags) || card.tags.some((t) => typeof t !== 'string')) {
    addError(relPath, `${label}: "tags" must be an array of strings.`);
  }

  if (typeof card.title !== 'string') {
    addError(relPath, `${label}: "title" must be a string (use "" for quotes).`);
  }

  if (typeof card.body !== 'string' || !card.body.trim()) {
    addError(relPath, `${label}: Missing or empty "body".`);
  }

  if (card.source === null) {
    // Allowed by Ember Card schema: source is { name, url, license } | null
  } else if (card.source === undefined) {
    if (card.type !== 'challenge' && card.type !== 'reflection') {
      addError(relPath, `${label}: Missing "source" (use { name, url, license } or null).`);
    }
  } else if (typeof card.source !== 'object' || Array.isArray(card.source)) {
    addError(relPath, `${label}: "source" must be an object ({ name, url, license }) or null.`);
  } else {
    if (typeof card.source.name !== 'string') {
      addError(relPath, `${label}: "source.name" must be a string.`);
    }
    if (typeof card.source.url !== 'string') {
      addError(relPath, `${label}: "source.url" must be a string (use "" if unavailable).`);
    }
    if (card.source.license !== undefined && typeof card.source.license !== 'string') {
      addError(relPath, `${label}: "source.license" must be a string.`);
    }
  }

  if (card.image !== null && card.image !== undefined) {
    if (typeof card.image !== 'object' || Array.isArray(card.image)) {
      addError(relPath, `${label}: "image" must be null or an object ({ url, credit }).`);
    } else {
      const hasUrl = typeof card.image.url === 'string' && card.image.url.trim().length > 0;
      const hasCredit = typeof card.image.credit === 'string' && card.image.credit.trim().length > 0;
      if (hasCredit && !hasUrl) {
        addError(relPath, `${label}: "image.credit" is set without "image.url". Use "image": null when there is no photo.`);
      }
      if (!hasUrl && !hasCredit) {
        addWarning(relPath, `${label}: "image" object has no url. Prefer "image": null.`);
      }
    }
  }

  if (card.createdAt !== undefined && card.createdAt !== null && card.createdAt !== '') {
    const validDate = typeof card.createdAt === 'number'
      ? Number.isFinite(card.createdAt)
      : Number.isFinite(Date.parse(String(card.createdAt)));
    if (!validDate) {
      addError(relPath, `${label}: Invalid "createdAt" value ("${card.createdAt}"). Use ISO date string.`);
    }
  }

  if (card.type === 'history') {
    const hasEra = Array.isArray(card.tags) && card.tags.some((t) => ERA_REGEX.test(t));
    if (!hasEra) {
      addError(relPath, `${label}: History card missing era tag matching /\\d{3,4}|BC|AD|BCE|CE|century/i.`);
    }
  }

  if (card.type === 'quote') {
    if (card.title && card.title.trim() !== '') {
      addWarning(relPath, `${label}: Quote card should have "title": "" (author goes in "source.name").`);
    }
    if (!card.source || !card.source.name || !card.source.name.trim()) {
      addWarning(relPath, `${label}: Quote card has empty "source.name" (author).`);
    }
  }

  if (card.type === 'news') {
    if (!card.source || !card.source.url || !card.source.url.trim()) {
      addWarning(relPath, `${label}: News card missing "source.url" for "Read source" link.`);
    }
    if (!card.createdAt) {
      addWarning(relPath, `${label}: News card missing "createdAt" date.`);
    }
  }
}

function extractCardsFromBook(data) {
  const map = new Map();
  if (!data || !Array.isArray(data.chapters)) return map;
  for (const ch of data.chapters) {
    if (!ch || !Array.isArray(ch.cards)) continue;
    for (const c of ch.cards) {
      if (c && typeof c.id === 'string' && c.id.trim()) map.set(c.id, c);
    }
  }
  return map;
}

function extractCardsFromFeed(data) {
  const map = new Map();
  if (!data || !Array.isArray(data.cards)) return map;
  for (const c of data.cards) {
    if (c && typeof c.id === 'string' && c.id.trim()) map.set(c.id, c);
  }
  return map;
}

function checkCuratedImmutability(relPath, currentData, extractor, label) {
  const headData = readGitHeadJson(relPath);
  if (!headData) return;

  const oldCards = extractor(headData);
  const newCards = extractor(currentData);

  for (const [id, oldCard] of oldCards.entries()) {
    if (!newCards.has(id)) {
      addError(relPath, `${label} immutability violation: existing card id "${id}" was removed.`);
      continue;
    }
    const newCard = newCards.get(id);
    if (canonicalString(oldCard) !== canonicalString(newCard)) {
      addError(relPath, `${label} immutability violation: existing card id "${id}" was modified.`);
    }
  }
}

function inferTopicFromFeedFile(relPath) {
  const base = path.basename(relPath, '.json');
  return base.replace(/-(en|bn)$/i, '');
}

function validateBooks(bookFiles, gitReady, noGitCheck) {
  const indexRel = path.join('books', 'index.json');
  const hasIndex = bookFiles.some((f) => toPosix(f) === 'books/index.json');
  const indexMap = new Map();
  const chapterCountsByFile = new Map();

  for (const relPath of bookFiles) {
    const posix = toPosix(relPath);
    if (posix === 'books/index.json') continue;

    const data = readJsonFile(relPath);
    if (!data) continue;

    if (!data || typeof data !== 'object' || !Array.isArray(data.chapters)) {
      addError(relPath, 'Book file root must be an object with a "chapters" array.');
      continue;
    }

    let nonEmptyChapters = 0;
    data.chapters.forEach((ch, idx) => {
      if (!ch || typeof ch !== 'object' || !Array.isArray(ch.cards)) {
        addError(relPath, `Chapter[${idx}] must be an object with a "cards" array.`);
        return;
      }
      if (ch.index !== undefined && !Number.isInteger(ch.index)) {
        addError(relPath, `Chapter[${idx}]: "index" must be an integer.`);
      }
      if (ch.cards.length === 0) {
        addError(relPath, `Chapter[${idx}] ("${ch.title || ''}") is empty (0 cards). Remove empty chapters.`);
        return;
      }
      nonEmptyChapters++;
      ch.cards.forEach((card, ci) => {
        validateCard(relPath, card, `ch[${idx}].cards[${ci}]`);
      });
    });

    chapterCountsByFile.set(posix, nonEmptyChapters);

    if (PROTECTED_BOOKS.has(posix)) {
      if (gitReady && !noGitCheck) {
        checkCuratedImmutability(relPath, data, extractCardsFromBook, 'Protected book');
      }
    }
  }

  if (!hasIndex) {
    if (bookFiles.length > 0) {
      addError('books/index.json', 'Missing books/index.json (required when book files exist).');
    }
    return;
  }

  const indexData = readJsonFile(indexRel);
  if (!indexData) return;

  if (!indexData || typeof indexData !== 'object' || !Array.isArray(indexData.books)) {
    addError('books/index.json', 'Root must be an object with a "books" array.');
    return;
  }

  for (let i = 0; i < indexData.books.length; i++) {
    const book = indexData.books[i];
    if (!book || typeof book !== 'object') {
      addError('books/index.json', `books[${i}] must be an object.`);
      continue;
    }
    if (typeof book.id !== 'string' || !book.id.trim()) {
      addError('books/index.json', `books[${i}]: Missing or invalid "id".`);
      continue;
    }
    if (indexMap.has(book.id)) {
      addError('books/index.json', `Duplicate book id "${book.id}".`);
      continue;
    }
    indexMap.set(book.id, book);

    if (typeof book.title !== 'string' || !book.title.trim()) {
      addError('books/index.json', `Book "${book.id}": Missing or empty "title".`);
    }
    if (typeof book.author !== 'string' || !book.author.trim()) {
      addWarning('books/index.json', `Book "${book.id}": Missing or empty "author".`);
    }
    if (book.languages !== undefined) {
      if (!Array.isArray(book.languages) || book.languages.length === 0 || book.languages.some((l) => !VALID_LANGS.has(l))) {
        addError('books/index.json', `Book "${book.id}": "languages" must be a non-empty array of "en" / "bn".`);
      }
    }
    if (!Number.isInteger(book.chapterCount) || book.chapterCount < 0) {
      addError('books/index.json', `Book "${book.id}": "chapterCount" must be a non-negative integer.`);
      continue;
    }

    const langs = Array.isArray(book.languages) && book.languages.length ? book.languages : ['en'];
    let matchedAny = false;
    for (const lang of langs) {
      const langFile = `books/${book.id}-${lang}.json`;
      if (chapterCountsByFile.has(langFile)) {
        matchedAny = true;
        const actual = chapterCountsByFile.get(langFile);
        if (actual !== book.chapterCount) {
          addError('books/index.json', `Book "${book.id}": chapterCount is ${book.chapterCount}, but ${langFile} has ${actual} non-empty chapter(s).`);
        }
      }
    }
    const singleFile = `books/${book.id}.json`;
    if (!matchedAny && chapterCountsByFile.has(singleFile)) {
      const actual = chapterCountsByFile.get(singleFile);
      if (actual !== book.chapterCount) {
        addError('books/index.json', `Book "${book.id}": chapterCount is ${book.chapterCount}, but ${singleFile} has ${actual} non-empty chapter(s).`);
      }
    }
  }

  for (const posix of chapterCountsByFile.keys()) {
    const base = path.posix.basename(posix, '.json');
    const inferredId = base.replace(/-(en|bn)$/i, '');
    if (!indexMap.has(inferredId)) {
      addWarning(posix, `Book file is not listed in books/index.json (expected id "${inferredId}").`);
    }
  }
}

function validateFeeds(feedFiles, topicModes, gitReady, noGitCheck) {
  for (const relPath of feedFiles) {
    const data = readJsonFile(relPath);
    if (!data) continue;

    if (!data || typeof data !== 'object' || !Array.isArray(data.cards)) {
      addError(relPath, 'Feed file root must be an object with a "cards" array.');
      continue;
    }

    data.cards.forEach((card, i) => {
      validateCard(relPath, card, `cards[${i}]`);
    });

    const topic = inferTopicFromFeedFile(relPath);
    const mode = topicModes.get(topic);
    if (mode === 'curated' && gitReady && !noGitCheck) {
      checkCuratedImmutability(relPath, data, extractCardsFromFeed, `Curated topic "${topic}"`);
    }
  }
}

function main() {
  const { dry, noGitCheck } = parseArgs(process.argv.slice(2));
  if (dry) addInfo('--dry flag received (validator is always read-only).');

  const gitReady = !noGitCheck && isGitAvailable();
  if (!gitReady && !noGitCheck) {
    addInfo('Git repository not detected; skipped HEAD immutability diff for curated/protected files.');
  }

  const topicModes = loadTopicModes();
  const bookFiles = listJsonFiles('books');
  const feedFiles = listJsonFiles('feed');

  if (bookFiles.length === 0 && feedFiles.length === 0) {
    addWarning('content', 'No JSON files found under books/ or feed/.');
  }

  validateBooks(bookFiles, gitReady, noGitCheck);
  validateFeeds(feedFiles, topicModes, gitReady, noGitCheck);

  for (const line of infos) console.log(line);
  for (const line of warnings) console.warn(line);
  for (const line of errors) console.error(line);

  console.log('');
  console.log(`Checked: ${bookFiles.length} book file(s), ${feedFiles.length} feed file(s), ${globalIds.size} unique card id(s).`);
  console.log(`Summary: ${errors.length} error(s), ${warnings.length} warning(s).`);

  if (errors.length > 0) {
    console.error('RESULT: FAIL');
    process.exit(1);
  }
  console.log('RESULT: PASS');
}

main();
