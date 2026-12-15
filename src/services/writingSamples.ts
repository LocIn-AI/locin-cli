/**
 * Turns what a user gives us as "my writing" (pasted text, .txt/.md/.json files, or a
 * ChatGPT / Claude chat export) into plain sample text. Runs here, so a chat export never
 * leaves the machine: only the capped sample text is sent for analysis. Same logic as the
 * web app's writingSamples.ts.
 */

/** Same cap as the API (WRITING_SAMPLE_MAX_CHARS in the backend). */
export const WRITING_SAMPLE_MAX_CHARS = 40_000
export const WRITING_SAMPLE_MIN_CHARS = 200
/** One message or paragraph never takes more than this, so one pasted document cannot fill the sample. */
const PER_SAMPLE_MAX = 1500
const MIN_SAMPLE = 20

export type SampleKind = 'chatgpt' | 'claude' | 'json' | 'text'

const isObj = (v: unknown): v is Record<string, unknown> => !!v && typeof v === 'object' && !Array.isArray(v)

/** ChatGPT `conversations.json`: conversations with a `mapping` of message nodes. Only role "user". */
function chatgptUserMessages(data: unknown[]): string[] | null {
  if (!data.some((c) => isObj(c) && isObj(c.mapping))) return null
  const out: string[] = []
  for (const conv of data) {
    if (!isObj(conv) || !isObj(conv.mapping)) continue
    for (const node of Object.values(conv.mapping)) {
      const msg = isObj(node) ? node.message : null
      if (!isObj(msg) || !isObj(msg.author) || msg.author.role !== 'user') continue
      const parts = isObj(msg.content) && Array.isArray(msg.content.parts) ? msg.content.parts : []
      for (const p of parts) if (typeof p === 'string') out.push(p)
    }
  }
  return out
}

/** Claude export: conversations with `chat_messages`. Only sender "human". */
function claudeUserMessages(data: unknown[]): string[] | null {
  if (!data.some((c) => isObj(c) && Array.isArray(c.chat_messages))) return null
  const out: string[] = []
  for (const conv of data) {
    if (!isObj(conv) || !Array.isArray(conv.chat_messages)) continue
    for (const m of conv.chat_messages) {
      if (!isObj(m) || m.sender !== 'human') continue
      if (typeof m.text === 'string' && m.text.trim()) out.push(m.text)
      else if (Array.isArray(m.content)) {
        for (const c of m.content) if (isObj(c) && c.type === 'text' && typeof c.text === 'string') out.push(c.text)
      }
    }
  }
  return out
}

function stringLeaves(v: unknown, out: string[] = []): string[] {
  if (typeof v === 'string') out.push(v)
  else if (Array.isArray(v)) for (const x of v) stringLeaves(x, out)
  else if (isObj(v)) for (const x of Object.values(v)) stringLeaves(x, out)
  return out
}

/** Prose only: code blocks pasted into a chat say nothing about how someone writes. */
const clean = (s: string) => s.replace(/```[\s\S]*?(```|$)/g, ' ').replace(/[ \t]+/g, ' ').replace(/\n{3,}/g, '\n\n').trim()

export function extractWritingSamples(fileName: string, content: string): { kind: SampleKind; samples: string[] } {
  let kind: SampleKind = 'text'
  let raw: string[] = [content]
  if (/\.json$/i.test(fileName)) {
    try {
      const data: unknown = JSON.parse(content)
      const list = Array.isArray(data) ? data : [data]
      const gpt = chatgptUserMessages(list)
      const claude = gpt ? null : claudeUserMessages(list)
      if (gpt) [kind, raw] = ['chatgpt', gpt]
      else if (claude) [kind, raw] = ['claude', claude]
      // Any other JSON of their writing: sentences only, not keys, ids or single words.
      else [kind, raw] = ['json', stringLeaves(data).filter((s) => s.trim().split(/\s+/).length >= 3)]
    } catch {
      // Not JSON after all: read it as text.
    }
  }
  const samples = raw.map(clean).filter((s) => s.length >= MIN_SAMPLE).map((s) => s.slice(0, PER_SAMPLE_MAX))
  return { kind, samples }
}

/** Joins samples under the cap. When there is too much, picks evenly across the whole set, not just the start. */
export function joinSamples(samples: string[], max = WRITING_SAMPLE_MAX_CHARS): string {
  const total = samples.reduce((n, s) => n + s.length + 2, 0)
  const step = total > max ? total / max : 1
  const picked: string[] = []
  let used = 0
  for (let i = 0; Math.floor(i) < samples.length; i += step) {
    const s = samples[Math.floor(i)]
    if (used + s.length + 2 > max) continue
    picked.push(s)
    used += s.length + 2
  }
  return picked.join('\n\n')
}
