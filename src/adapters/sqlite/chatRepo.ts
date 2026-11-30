import type { ChatScope, Citation, ConversationDto, MessageDto, RetrievalTrace } from '../../shared/schemas';
import { asNumber, asString, type Database, type Row } from './database';

function parse<T>(value: unknown, fallback: T): T {
  try {
    return value === null || value === undefined ? fallback : (JSON.parse(asString(value)) as T);
  } catch {
    return fallback;
  }
}

const DEFAULT_SCOPE: ChatScope = { kind: 'all', rootIds: [], tags: [], docIds: [] };

function toConversation(r: Row): ConversationDto {
  return {
    id: asString(r['id']),
    title: asString(r['title']),
    scope: parse<ChatScope>(r['scope_json'], DEFAULT_SCOPE),
    createdAt: asNumber(r['created_at']),
    updatedAt: asNumber(r['updated_at']),
    messageCount: asNumber(r['message_count']),
  };
}

function toMessage(r: Row): MessageDto {
  return {
    id: asString(r['id']),
    conversationId: asString(r['conversation_id']),
    role: asString(r['role']) as MessageDto['role'],
    content: asString(r['content']),
    status: asString(r['status']) as MessageDto['status'],
    citations: parse<Citation[]>(r['citations_json'], []),
    trace: parse<RetrievalTrace | null>(r['trace_json'], null),
    createdAt: asNumber(r['created_at']),
  };
}

/** Conversations and messages (multi-turn history, citations, retrieval traces). */
export class ChatRepo {
  constructor(private readonly db: Database) {}

  /** Messages left `streaming` by a crash are marked `stopped`. */
  recoverStreaming(): number {
    return this.db.run("UPDATE messages SET status = 'stopped' WHERE status = 'streaming'").changes;
  }

  list(): ConversationDto[] {
    return this.db.all('SELECT c.*, (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count FROM conversations c ORDER BY c.updated_at DESC').map(toConversation);
  }

  get(id: string): ConversationDto | null {
    const r = this.db.get('SELECT c.*, (SELECT COUNT(*) FROM messages m WHERE m.conversation_id = c.id) AS message_count FROM conversations c WHERE c.id = ?', [id]);
    return r ? toConversation(r) : null;
  }

  create(c: { id: string; title: string; scope: ChatScope; now: number }): void {
    this.db.run('INSERT INTO conversations(id, title, scope_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?)', [c.id, c.title, JSON.stringify(c.scope), c.now, c.now]);
  }

  delete(id: string): void {
    this.db.run('DELETE FROM conversations WHERE id = ?', [id]);
  }

  update(id: string, patch: { title?: string; scope?: ChatScope; now: number }): void {
    if (patch.title !== undefined) this.db.run('UPDATE conversations SET title = ? WHERE id = ?', [patch.title, id]);
    if (patch.scope !== undefined) this.db.run('UPDATE conversations SET scope_json = ? WHERE id = ?', [JSON.stringify(patch.scope), id]);
    this.db.run('UPDATE conversations SET updated_at = ? WHERE id = ?', [patch.now, id]);
  }

  messages(conversationId: string): MessageDto[] {
    return this.db.all('SELECT * FROM messages WHERE conversation_id = ? ORDER BY created_at, rowid', [conversationId]).map(toMessage);
  }

  getMessage(id: string): MessageDto | null {
    const r = this.db.get('SELECT * FROM messages WHERE id = ?', [id]);
    return r ? toMessage(r) : null;
  }

  deleteMessage(id: string): void {
    this.db.run('DELETE FROM messages WHERE id = ?', [id]);
  }

  insertMessage(m: MessageDto): void {
    this.db.run('INSERT INTO messages(id, conversation_id, role, content, status, citations_json, trace_json, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)', [
      m.id, m.conversationId, m.role, m.content, m.status, JSON.stringify(m.citations), m.trace ? JSON.stringify(m.trace) : null, m.createdAt,
    ]);
  }

  finishMessage(id: string, patch: { content: string; status: MessageDto['status']; citations: Citation[]; trace: RetrievalTrace | null }): void {
    this.db.run('UPDATE messages SET content = ?, status = ?, citations_json = ?, trace_json = ? WHERE id = ?', [
      patch.content, patch.status, JSON.stringify(patch.citations), patch.trace ? JSON.stringify(patch.trace) : null, id,
    ]);
  }
}
