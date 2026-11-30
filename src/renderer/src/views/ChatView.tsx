import { Bot, Copy, FilePlus2, MessageSquarePlus, RefreshCw, Send, ShieldCheck, Square, Trash2, User } from 'lucide-react';
import { answerToMarkdown } from '../../../domain/chat/rag';
import { useCallback, useEffect, useRef, useState } from 'react';
import type { ChatScope, ChatStreamEvent, ConversationDetail, MessageDto } from '../../../shared/schemas';
import { Empty, ErrorNote, Spinner } from '../components/common';
import { MarkdownPreview } from '../components/markdown/MarkdownPreview';
import { RetrievalTrace } from '../components/RetrievalTrace';
import { SourceInspector } from '../components/SourceInspector';
import { errorText, invoke, useEvent, useIpc } from '../lib/api';
import { relativeTime } from '../lib/format';
import { navigate, routes, type Route } from '../lib/router';
import { useAppStore } from '../lib/store';

export function ChatView({ route }: { route: Route }) {
  const conversationId = route.segments[1] ?? null;
  const ask = route.query.get('ask');
  const [listVersion, setListVersion] = useState(0);
  const list = useIpc('chat.list', undefined, String(listVersion));
  const toast = useAppStore((s) => s.toast);
  const startedAsk = useRef<string | null>(null);

  // "Ask AI" from the palette / spotlight: open a new conversation and send the question.
  useEffect(() => {
    if (!ask || startedAsk.current === ask) return;
    startedAsk.current = ask;
    invoke('chat.create', {})
      .then((c) => navigate(`/chat/${encodeURIComponent(c.id)}?send=${encodeURIComponent(ask)}`))
      .catch((e: unknown) => toast('error', errorText(e)));
  }, [ask, toast]);

  const newChat = (): void => {
    invoke('chat.create', {})
      .then((c) => {
        setListVersion((v) => v + 1);
        navigate(routes.chat(c.id));
      })
      .catch((e: unknown) => toast('error', errorText(e)));
  };

  return (
    <div className="flex h-full min-h-0">
      <aside className="flex w-60 shrink-0 flex-col border-r border-slate-200 dark:border-slate-800">
        <div className="p-3">
          <button type="button" className="btn btn-primary w-full justify-center" onClick={newChat} data-testid="new-chat">
            <MessageSquarePlus size={15} /> New chat
          </button>
        </div>
        <ul className="min-h-0 flex-1 overflow-y-auto px-2 pb-3">
          {list.data?.map((c) => (
            <li key={c.id} className="group flex items-center">
              <button type="button" onClick={() => navigate(routes.chat(c.id))} className={`min-w-0 flex-1 rounded-md px-2 py-1.5 text-left text-sm ${c.id === conversationId ? 'bg-brand-100 text-brand-800 dark:bg-brand-500/15 dark:text-brand-100' : 'hover:bg-slate-100 dark:hover:bg-slate-800'}`}>
                <div className="truncate">{c.title}</div>
                <div className="text-[11px] text-slate-400">
                  {c.messageCount} messages · {relativeTime(c.updatedAt)}
                </div>
              </button>
              <button
                type="button"
                className="btn btn-ghost p-1 opacity-0 group-hover:opacity-100"
                aria-label={`Delete ${c.title}`}
                onClick={() =>
                  invoke('chat.delete', { id: c.id })
                    .then(() => {
                      setListVersion((v) => v + 1);
                      if (c.id === conversationId) navigate(routes.chat());
                    })
                    .catch((e: unknown) => toast('error', errorText(e)))
                }
              >
                <Trash2 size={13} />
              </button>
            </li>
          ))}
        </ul>
      </aside>
      {conversationId ? (
        <Conversation key={conversationId} id={conversationId} autoSend={route.query.get('send')} onChanged={() => setListVersion((v) => v + 1)} />
      ) : (
        <div className="flex-1">
          <Empty title="Grounded chat with your notes" icon={<Bot size={30} className="text-slate-300" />}>
            Answers cite the exact passages they use. Strict grounding refuses to answer when your notes lack evidence.
            <div className="mt-4">
              <button type="button" className="btn btn-primary" onClick={newChat}>
                Start a conversation
              </button>
            </div>
          </Empty>
        </div>
      )}
    </div>
  );
}

function Conversation({ id, autoSend, onChanged }: { id: string; autoSend: string | null; onChanged: () => void }) {
  const [conv, setConv] = useState<ConversationDetail | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [text, setText] = useState('');
  const [streamId, setStreamId] = useState<string | null>(null);
  const [inspect, setInspect] = useState<{ chunkId: string; index: number } | null>(null);
  const settings = useAppStore((s) => s.settings);
  const [strict, setStrict] = useState(settings?.chat.strictDefault ?? true);
  const [showScope, setShowScope] = useState(false);
  const bottom = useRef<HTMLDivElement | null>(null);
  const autoSent = useRef(false);
  const toast = useAppStore((s) => s.toast);

  useEffect(() => {
    invoke('chat.get', { id })
      .then(setConv)
      .catch((e: unknown) => setError(errorText(e)));
  }, [id]);

  useEffect(() => {
    bottom.current?.scrollIntoView({ block: 'end' });
  }, [conv?.messages]);

  const patchMessage = useCallback((messageId: string, fn: (m: MessageDto) => MessageDto): void => setConv((c) => (c ? { ...c, messages: c.messages.map((m) => (m.id === messageId ? fn(m) : m)) } : c)), []);

  // Stream events can arrive before chat.send resolves; they are buffered until the stream id is known.
  const activeStream = useRef<string | null>(null);
  const awaitingSend = useRef(false);
  const buffered = useRef<ChatStreamEvent[]>([]);

  const applyEvent = useCallback(
    (e: ChatStreamEvent) => {
      if (e.type === 'token') patchMessage(e.messageId, (m) => ({ ...m, content: m.content + e.token }));
      else if (e.type === 'trace') patchMessage(e.messageId, (m) => ({ ...m, trace: e.trace }));
      else {
        const final = e.message;
        if (final) patchMessage(e.messageId, () => final);
        if (e.type === 'error') toast('error', e.error);
        activeStream.current = null;
        setStreamId(null);
        onChanged();
      }
    },
    [onChanged, toast, patchMessage],
  );

  useEvent('chat.stream', (e) => {
    if (activeStream.current === e.streamId) applyEvent(e);
    else if (awaitingSend.current) buffered.current.push(e);
  });

  const send = useCallback(
    (question: string) => {
      const q = question.trim();
      if (!q || streamId || awaitingSend.current || !conv) return;
      setText('');
      awaitingSend.current = true;
      buffered.current = [];
      invoke('chat.send', { conversationId: conv.id, text: q, strict })
        .then((r) => {
          const assistant: MessageDto = { id: r.assistantMessageId, conversationId: conv.id, role: 'assistant', content: '', status: 'streaming', citations: [], trace: null, createdAt: Date.now() };
          setConv((c) => (c ? { ...c, messages: [...c.messages, r.userMessage, assistant] } : c));
          activeStream.current = r.streamId;
          setStreamId(r.streamId);
          const early = buffered.current.filter((e) => e.streamId === r.streamId);
          buffered.current = [];
          for (const e of early) applyEvent(e);
        })
        .catch((e: unknown) => toast('error', errorText(e)))
        .finally(() => {
          awaitingSend.current = false;
        });
    },
    [conv, streamId, strict, toast, applyEvent],
  );

  /** Replaces the latest answer with a freshly generated one. */
  const regenerate = useCallback(
    (messageId: string) => {
      if (streamId || awaitingSend.current || !conv) return;
      awaitingSend.current = true;
      buffered.current = [];
      invoke('chat.regenerate', { messageId, strict })
        .then((r) => {
          const assistant: MessageDto = { id: r.assistantMessageId, conversationId: conv.id, role: 'assistant', content: '', status: 'streaming', citations: [], trace: null, createdAt: Date.now() };
          setConv((c) => (c ? { ...c, messages: [...c.messages.filter((m) => m.id !== messageId), assistant] } : c));
          activeStream.current = r.streamId;
          setStreamId(r.streamId);
          const early = buffered.current.filter((e) => e.streamId === r.streamId);
          buffered.current = [];
          for (const e of early) applyEvent(e);
        })
        .catch((e: unknown) => toast('error', errorText(e)))
        .finally(() => {
          awaitingSend.current = false;
        });
    },
    [conv, streamId, strict, toast, applyEvent],
  );

  const copyAnswer = (m: MessageDto): void => {
    invoke('clipboard.writeText', { text: answerToMarkdown(m.content, m.citations) })
      .then(() => toast('success', 'Answer copied as Markdown'))
      .catch((e: unknown) => toast('error', errorText(e)));
  };

  const saveAsNote = (m: MessageDto): void => {
    invoke('chat.saveAsNote', { messageId: m.id })
      .then((doc) => toast('success', `Saved “${doc.title}” to your Inbox`))
      .catch((e: unknown) => toast('error', errorText(e)));
  };

  useEffect(() => {
    if (autoSend && conv && !autoSent.current && conv.messages.length === 0) {
      autoSent.current = true;
      send(autoSend);
      navigate(routes.chat(conv.id));
    }
  }, [autoSend, conv, send]);

  if (error) {
    return (
      <div className="flex-1 p-6">
        <ErrorNote message={error} />
      </div>
    );
  }
  if (!conv) {
    return (
      <div className="flex-1 p-6">
        <Spinner label="Loading conversation…" />
      </div>
    );
  }
  return (
    <div className="flex min-w-0 flex-1">
      <div className="flex min-w-0 flex-1 flex-col">
        <header className="flex items-center gap-2 border-b border-slate-200 px-5 py-2.5 dark:border-slate-800">
          <h1 className="flex-1 truncate font-semibold">{conv.title}</h1>
          <button type="button" className="btn text-xs" onClick={() => setShowScope(!showScope)} aria-expanded={showScope} data-testid="scope-button">
            Scope: {describeScope(conv.scope)}
          </button>
        </header>
        {showScope && (
          <ScopeEditor
            scope={conv.scope}
            onSave={(scope) =>
              invoke('chat.setScope', { id: conv.id, scope })
                .then((c) => {
                  setConv({ ...conv, scope: c.scope });
                  setShowScope(false);
                })
                .catch((e: unknown) => toast('error', errorText(e)))
            }
          />
        )}
        <div className="min-h-0 flex-1 overflow-y-auto px-5 py-4" data-testid="chat-messages">
          {conv.messages.length === 0 && <Empty title="Ask anything about your notes">For example: “How does reciprocal rank fusion combine rankings?”</Empty>}
          <ul className="mx-auto max-w-3xl space-y-5">
            {conv.messages.map((m) => (
              <li key={m.id} className="flex gap-3" data-testid={`message-${m.role}`}>
                <div className={`mt-1 flex h-7 w-7 shrink-0 items-center justify-center rounded-full ${m.role === 'user' ? 'bg-slate-200 dark:bg-slate-700' : 'bg-brand-600 text-white'}`}>{m.role === 'user' ? <User size={14} /> : <Bot size={14} />}</div>
                <div className="min-w-0 flex-1">
                  {m.role === 'user' ? (
                    <p className="selectable pt-1 whitespace-pre-wrap">{m.content}</p>
                  ) : (
                    <>
                      {m.content ? (
                        <MarkdownPreview
                          source={m.content}
                          citations
                          validCitations={m.status === 'streaming' ? undefined : new Set(m.citations.map((c) => c.index))}
                          onCitation={(n) => {
                            const chunk = m.citations.find((c) => c.index === n)?.chunkId ?? m.trace?.chunks[n - 1]?.chunkId;
                            if (chunk) setInspect({ chunkId: chunk, index: n });
                          }}
                        />
                      ) : (
                        <Spinner label={m.trace ? 'Generating…' : 'Searching your notes…'} />
                      )}
                      {m.status === 'stopped' && <p className="mt-1 text-xs text-amber-600">Generation stopped.</p>}
                      {m.citations.length > 0 && (
                        <div className="mt-2 flex flex-wrap gap-1.5" data-testid="citation-list">
                          {m.citations.map((c) => (
                            <button key={c.index} type="button" className="chip hover:bg-brand-100 dark:hover:bg-brand-500/20" onClick={() => setInspect({ chunkId: c.chunkId, index: c.index })} title={c.snippet}>
                              <b>[{c.index}]</b> {c.title}
                              {c.pageStart !== null ? ` · p.${c.pageStart}` : ''}
                            </button>
                          ))}
                        </div>
                      )}
                      {m.status !== 'streaming' && m.content && (
                        <div className="mt-2 flex gap-1" data-testid="message-actions">
                          <button type="button" className="btn btn-ghost px-1.5 py-1 text-xs" onClick={() => copyAnswer(m)} title="Copy answer and sources as Markdown">
                            <Copy size={13} /> Copy
                          </button>
                          {m.id === conv.messages[conv.messages.length - 1]?.id && (
                            <button type="button" className="btn btn-ghost px-1.5 py-1 text-xs" onClick={() => regenerate(m.id)} disabled={streamId !== null} title="Generate a new answer to the same question">
                              <RefreshCw size={13} /> Regenerate
                            </button>
                          )}
                          <button type="button" className="btn btn-ghost px-1.5 py-1 text-xs" onClick={() => saveAsNote(m)} title="Save as a note with citations as [[links]]">
                            <FilePlus2 size={13} /> Save as note
                          </button>
                        </div>
                      )}
                      {m.trace && <RetrievalTrace trace={m.trace} onOpenChunk={(chunkId, index) => setInspect({ chunkId, index })} />}
                    </>
                  )}
                </div>
              </li>
            ))}
          </ul>
          <div ref={bottom} />
        </div>
        <form
          className="border-t border-slate-200 px-5 py-3 dark:border-slate-800"
          onSubmit={(e) => {
            e.preventDefault();
            send(text);
          }}
        >
          <div className="mx-auto flex max-w-3xl items-end gap-2">
            <textarea
              className="input min-h-[44px] flex-1 resize-none"
              rows={Math.min(6, Math.max(1, text.split('\n').length))}
              placeholder="Ask your knowledge base…  (Enter to send, Shift+Enter for a new line)"
              value={text}
              onChange={(e) => setText(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Enter' && !e.shiftKey) {
                  e.preventDefault();
                  send(text);
                }
              }}
              aria-label="Chat message"
              data-testid="chat-input"
            />
            {streamId ? (
              <button type="button" className="btn btn-danger h-[44px]" onClick={() => void invoke('chat.stop', { streamId })} data-testid="stop-generation">
                <Square size={14} /> Stop
              </button>
            ) : (
              <button type="submit" className="btn btn-primary h-[44px]" disabled={!text.trim()} data-testid="chat-send">
                <Send size={14} /> Send
              </button>
            )}
          </div>
          <label className="mx-auto mt-2 flex max-w-3xl items-center gap-2 text-xs text-slate-500">
            <input type="checkbox" checked={strict} onChange={(e) => setStrict(e.target.checked)} data-testid="strict-toggle" />
            <ShieldCheck size={13} /> Strict grounding — answer only from retrieved notes and say so when evidence is missing
          </label>
        </form>
      </div>
      {inspect && (
        <div className="w-[440px] shrink-0">
          <SourceInspector chunkId={inspect.chunkId} index={inspect.index} onClose={() => setInspect(null)} />
        </div>
      )}
    </div>
  );
}

function describeScope(scope: ChatScope): string {
  switch (scope.kind) {
    case 'all':
      return 'Whole knowledge base';
    case 'roots':
      return `${scope.rootIds.length} folder(s)`;
    case 'tags':
      return scope.tags.map((t) => `#${t}`).join(', ') || 'tags';
    case 'docs':
      return `${scope.docIds.length} pinned document(s)`;
  }
}

function ScopeEditor({ scope, onSave }: { scope: ChatScope; onSave: (s: ChatScope) => void }) {
  const [draft, setDraft] = useState<ChatScope>(scope);
  const [docFilter, setDocFilter] = useState('');
  const roots = useIpc('roots.list', undefined);
  const suggest = useIpc('docs.suggest', undefined);
  const docs = useIpc('docs.list', { query: docFilter || undefined, limit: 50 }, docFilter);
  const toggle = (list: string[], v: string): string[] => (list.includes(v) ? list.filter((x) => x !== v) : [...list, v]);
  return (
    <div className="space-y-3 border-b border-slate-200 bg-slate-50 px-5 py-3 text-sm dark:border-slate-800 dark:bg-slate-900/50" data-testid="scope-editor">
      <div className="flex gap-4">
        {(['all', 'roots', 'tags', 'docs'] as const).map((k) => (
          <label key={k} className="flex items-center gap-1.5">
            <input type="radio" name="scope" checked={draft.kind === k} onChange={() => setDraft({ ...draft, kind: k })} />
            {{ all: 'Everything', roots: 'Folders', tags: 'Tags', docs: 'Pinned documents' }[k]}
          </label>
        ))}
      </div>
      {draft.kind === 'roots' && (
        <div className="flex flex-wrap gap-1.5">
          {roots.data?.map((r) => (
            <label key={r.id} className="chip cursor-pointer">
              <input type="checkbox" checked={draft.rootIds.includes(r.id)} onChange={() => setDraft({ ...draft, rootIds: toggle(draft.rootIds, r.id) })} /> {r.label}
            </label>
          ))}
        </div>
      )}
      {draft.kind === 'tags' && (
        <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
          {suggest.data?.tags.map((t) => (
            <label key={t.tag} className="chip cursor-pointer">
              <input type="checkbox" checked={draft.tags.includes(t.tag)} onChange={() => setDraft({ ...draft, tags: toggle(draft.tags, t.tag) })} /> #{t.tag}
            </label>
          ))}
        </div>
      )}
      {draft.kind === 'docs' && (
        <div className="space-y-1.5">
          <input className="input" placeholder="Find documents to pin…" value={docFilter} onChange={(e) => setDocFilter(e.target.value)} />
          <div className="flex max-h-32 flex-wrap gap-1.5 overflow-y-auto">
            {docs.data?.map((d) => (
              <label key={d.id} className="chip cursor-pointer">
                <input type="checkbox" checked={draft.docIds.includes(d.id)} onChange={() => setDraft({ ...draft, docIds: toggle(draft.docIds, d.id) })} /> {d.title}
              </label>
            ))}
          </div>
        </div>
      )}
      <button type="button" className="btn btn-primary" onClick={() => onSave(draft)}>
        Apply scope
      </button>
    </div>
  );
}
