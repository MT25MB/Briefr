import { useState } from 'react'
import { ChevronDown } from 'lucide-react'
import { Card, CardHeader } from './ui.jsx'

const TABS = [
  { key: 'needsAction', label: 'Needs action' },
  { key: 'fyi', label: 'FYI' },
  { key: 'noiseItems', label: 'Newsletters & promos' },
]

function ActionItem({ item, copied, onComplete, onCopy, onCopyChecklist }) {
  return (
    <li className={`border-b border-[var(--line)] py-4 last:border-0 ${item.done ? 'opacity-60' : ''}`}>
      <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
        <span className={`text-[0.9375rem] font-semibold text-[var(--ink)] ${item.done ? 'line-through' : ''}`}>
          {item.subjectOrTitle || item.sender}
        </span>
        {item.urgency && <span className="metadata text-[var(--warning)]">{item.urgency}</span>}
      </div>
      {item.subjectOrTitle && item.sender && (
        <p className="metadata mt-0.5">From {item.sender}</p>
      )}
      <p className="mt-1 text-[0.875rem] leading-relaxed text-[var(--muted)]">{item.summary}</p>
      {item.suggestedAction && (
        <p className="mt-2 text-[0.875rem] font-semibold text-[var(--ink)]">{item.suggestedAction}</p>
      )}
      {item.scheduleNote && (
        <p className="metadata mt-2 text-[var(--warning)]">{item.scheduleNote}</p>
      )}
      <div className="mt-3 flex flex-wrap gap-3">
        {item.done ? (
          <button
            type="button"
            onClick={() => onComplete(item.id, false)}
            aria-pressed
            className="quiet-button"
          >
            Undo
          </button>
        ) : (
          <button
            type="button"
            onClick={() => onComplete(item.id, true)}
            aria-pressed={false}
            className="quiet-button"
          >
            Mark done
          </button>
        )}
        {item.suggestedAction && (
          <button type="button" onClick={() => onCopy(item)} className="quiet-button">
            {copied === item.id ? 'Copied' : 'Copy draft reply'}
          </button>
        )}
        <button type="button" onClick={() => onCopyChecklist(item)} className="quiet-button">
          {copied === `${item.id}:check` ? 'Copied' : 'Copy checklist'}
        </button>
      </div>
    </li>
  )
}

function SimpleItem({ item, showCategory = false }) {
  return (
    <li className="border-b border-[var(--line)] py-3 last:border-0">
      <span className="text-[0.875rem] font-semibold text-[var(--ink)]">{item.sender}</span>
      {showCategory && item.category && (
        <span className="metadata ml-2">{item.category}</span>
      )}
      <p className="metadata mt-0.5">{item.summary}</p>
    </li>
  )
}

export default function TriageCard({ id, triage, loading = false, onTriage, onComplete, onClear }) {
  const [input, setInput] = useState('')
  const [tab, setTab] = useState('needsAction')
  const [showNoise, setShowNoise] = useState(false)
  const [copied, setCopied] = useState('')
  const [copyError, setCopyError] = useState('')

  const groups = triage?.needsAction ?? []
  const noiseItems = triage?.noiseItems ?? []
  const hasResult =
    groups.length + (triage?.fyi?.length ?? 0) + noiseItems.length > 0
  const openCount = groups.filter((item) => !item.done).length

  const submit = () => {
    if (!input.trim() || loading) return
    onTriage(input.trim())
  }

  const reset = () => {
    onClear?.()
    setInput('')
    setTab('needsAction')
    setShowNoise(false)
    setCopied('')
  }

  const copyStep = async (item) => {
    try {
      await navigator.clipboard.writeText(item.suggestedAction)
      setCopyError('')
      setCopied(item.id)
      window.setTimeout(() => setCopied(''), 1800)
    } catch {
      setCopied('')
      setCopyError('Copy failed. Your browser blocked clipboard access, so nothing was copied.')
    }
  }

  const copyChecklist = async (item) => {
    const step = item.suggestedAction || item.summary || 'Handle this today.'
    const line = `- [ ] ${step}${item.urgency ? ` (${item.urgency})` : ''}`
    try {
      await navigator.clipboard.writeText(line)
      setCopyError('')
      setCopied(`${item.id}:check`)
      window.setTimeout(() => setCopied(''), 1800)
    } catch {
      setCopied('')
      setCopyError('Copy failed. Your browser blocked clipboard access, so nothing was copied.')
    }
  }

  const visible = tab === 'noiseItems' ? noiseItems : triage?.[tab] ?? []

  return (
    <Card id={id} tabIndex={-1}>
      <CardHeader
        title="Your inbox"
        action={<span className="metadata tnum">{openCount} need a reply</span>}
      />

      <div className="px-6 py-5">
        <section aria-label="Quick paste">
          <h3 className="reading-title">Quick paste</h3>
          <p className="metadata mt-1">
            Paste one message or several emails, texts, or chat snippets. Each is sorted on its own for today's briefing. Your pasted text is processed only to sort it and is not saved or logged in plaintext. Only the sorted results and check-offs are kept, on this device or in your account if you sign in.
          </p>
          <label htmlFor="triage-input" className="sr-only">Message to sort</label>
          <textarea
            id="triage-input"
            value={input}
            onChange={(event) => setInput(event.target.value)}
            onKeyDown={(event) => {
              if ((event.metaKey || event.ctrlKey) && event.key === 'Enter') submit()
            }}
            rows={3}
            placeholder="Can you approve invoice #2048 by noon?"
            className="field mt-3 resize-y leading-relaxed"
          />
          <div className="mt-3 flex flex-wrap gap-3">
            <button type="button" onClick={submit} disabled={!input.trim() || loading} className="primary-button disabled:opacity-40">
              {loading ? 'Sorting…' : 'Sort this message'}
            </button>
            {hasResult && (
              <button type="button" onClick={reset} className="quiet-button">Clear Triage</button>
            )}
          </div>
          {copyError && (
            <p role="alert" className="metadata mt-2 text-[var(--danger)]">{copyError}</p>
          )}
          {hasResult && (
            <p className="metadata mt-2">
              Sorted {triage.source === 'ai' ? 'with AI' : 'on your device'} · today only
            </p>
          )}
        </section>

        <div className="mt-6 flex flex-wrap gap-6" role="tablist" aria-label="Inbox groups">
          {TABS.map(({ key, label }) => {
            const active = tab === key
            const count = key === 'noiseItems' ? (triage?.noiseCount ?? noiseItems.length) : (triage?.[key] ?? []).length
            return (
              <button
                key={key}
                type="button"
                role="tab"
                id={`triage-tab-${key}`}
                aria-controls="triage-panel"
                onClick={() => setTab(key)}
                tabIndex={active ? 0 : -1}
                onKeyDown={(event) => {
                  const index = TABS.findIndex((entry) => entry.key === tab)
                  let next = null
                  if (event.key === 'ArrowRight') next = (index + 1) % TABS.length
                  else if (event.key === 'ArrowLeft') next = (index - 1 + TABS.length) % TABS.length
                  else if (event.key === 'Home') next = 0
                  else if (event.key === 'End') next = TABS.length - 1
                  else return
                  event.preventDefault()
                  setTab(TABS[next].key)
                  event.currentTarget.parentElement?.querySelectorAll('[role="tab"]')?.[next]?.focus()
                }}
                aria-selected={active}
                className={`-mb-px inline-flex min-h-12 items-center gap-2 border-b-2 text-[0.875rem] font-semibold ${
                  active ? 'border-[var(--accent)] text-[var(--accent)]' : 'border-transparent text-[var(--faint)] hover:text-[var(--ink)]'
                }`}
              >
                {label}
                <span className="metadata tnum">{count}</span>
              </button>
            )
          })}
        </div>

        <p aria-live="polite" className="sr-only">
          {loading ? 'Sorting your message' : `${visible.length} items in this group`}
        </p>

        <div id="triage-panel" role="tabpanel" aria-labelledby={`triage-tab-${tab}`} tabIndex={0}>
        {tab === 'noiseItems' ? (
          <div className="mt-3">
            <button
              type="button"
              onClick={() => setShowNoise((value) => !value)}
              aria-expanded={showNoise}
              className="flex min-h-12 w-full items-center gap-2 text-left text-[0.875rem] font-semibold text-[var(--muted)] hover:text-[var(--ink)]"
            >
              <ChevronDown size={14} className={`shrink-0 transition-transform ${showNoise ? 'rotate-180' : ''}`} aria-hidden="true" />
              {showNoise ? 'Hide newsletters and promos' : `Show ${visible.length} newsletters and promos`}
            </button>
            {showNoise && (
              <ul className="mt-2">
                {visible.length ? (
                  visible.map((item) => <SimpleItem key={item.id} item={item} showCategory />)
                ) : (
                  <li className="metadata py-4">Nothing here.</li>
                )}
              </ul>
            )}
          </div>
        ) : visible.length ? (
          <ul className="mt-2">
            {tab === 'needsAction'
              ? visible.map((item) => (
                  <ActionItem
                    key={item.id}
                    item={item}
                    copied={copied}
                    onComplete={onComplete}
                    onCopy={copyStep}
                    onCopyChecklist={copyChecklist}
                  />
                ))
              : visible.map((item) => <SimpleItem key={item.id} item={item} />)}
          </ul>
        ) : (
          <p className="metadata py-5">
            {hasResult ? 'Nothing in this group.' : 'Paste a message above to sort your inbox.'}
          </p>
        )}
        </div>
      </div>
    </Card>
  )
}
