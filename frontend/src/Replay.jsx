import { useState, useEffect } from 'react'
import Editor from '@monaco-editor/react'

const PAUSE_MS = 60 * 1000 // idle time this long counts as a pause

function formatTime(ms) {
  const total = Math.max(0, Math.floor(ms / 1000))
  const m = Math.floor(total / 60)
  const s = total % 60
  return `${m}:${String(s).padStart(2, '0')}`
}

export default function Replay({ roomId, onClose }) {
  const [events, setEvents] = useState([])
  const [index, setIndex] = useState(0)
  const [loading, setLoading] = useState(true)
  const [playing, setPlaying] = useState(false)

  useEffect(() => {
    fetch(`http://localhost:3001/replay?roomId=${roomId}`)
      .then((res) => res.json())
      .then((data) => {
        setEvents(data.events)
        setIndex(Math.max(data.events.length - 1, 0))
        setLoading(false)
      })
  }, [roomId])

  useEffect(() => {
    if (!playing) return
    if (index >= events.length - 1) {
      setPlaying(false)
      return
    }
    const timer = setTimeout(() => setIndex((i) => i + 1), 80)
    return () => clearTimeout(timer)
  }, [playing, index, events.length])

  if (loading) return null

  // The code at this moment = the latest event (up to now) that carries code
  // The code at this moment = the latest event (up to now) that carries code
  let codeNow = ''
  for (let i = index; i >= 0; i--) {
    if (events[i] && events[i].code !== undefined) {
      codeNow = events[i].code
      break
    }
  }

  // The language at this moment = the latest event (up to now) that names one
  let langNow = 'python'
  for (let i = index; i >= 0; i--) {
    if (events[i] && events[i].language) {
      langNow = events[i].language
      break
    }
  }

  const startTime = events.length ? events[0].t : 0
  const now = events[index] ? events[index].t - startTime : 0
  const total = events.length ? events[events.length - 1].t - startTime : 0

  // Key moments: runs, problem switches, and signals
  const moments = []
  events.forEach((e, i) => {
    if (e.type === 'run' || e.type === 'problem' || e.type === 'signal') {
      moments.push({ ...e, i })
    }

    // A pause = idle time that is NOT explained by time spent away from the page
    const gap = i > 0 ? e.t - events[i - 1].t : 0
    const awayPart = e.type === 'signal' && e.kind === 'away' ? e.seconds * 1000 : 0
    if (gap - awayPart >= PAUSE_MS) {
      moments.push({ type: 'signal', kind: 'pause', seconds: (gap - awayPart) / 1000, t: e.t, i })
    }
  })
  moments.sort((a, b) => a.i - b.i)

  // Counts for the summary chips
  const pastes = moments.filter((m) => m.kind === 'paste')
  const aways = moments.filter((m) => m.kind === 'away')
  const pauses = moments.filter((m) => m.kind === 'pause')
  const awayTotal = aways.reduce((sum, m) => sum + m.seconds, 0)

  function describe(m) {
    if (m.type === 'problem') return 'Problem changed'
    if (m.type === 'run') return `${m.role} clicked ${m.mode}: passed ${m.passed} / ${m.total}`
    if (m.kind === 'paste') return `Pasted ${m.lines} line(s), ${m.chars} characters`
    if (m.kind === 'away') return `Left the page for ${m.seconds}s`
    if (m.kind === 'pause') return `No activity for ${formatTime(m.seconds * 1000)}`
    return ''
  }

  function startPlaying() {
    if (index >= events.length - 1) setIndex(0)
    setPlaying(true)
  }

  return (
    <div className="overlay">
      <div className="modal">
        <div className="modal-header">
          <h2>Interview replay</h2>
          <button className="small" onClick={onClose}>Close</button>
        </div>

        {events.length === 0 ? (
          <p className="empty">Nothing recorded yet. Type some code in the candidate window first.</p>
        ) : (
          <>
            <div className="chips">
              <span className="chip">Pastes: {pastes.length}</span>
              <span className="chip">
                Left the page: {aways.length}x{aways.length > 0 && ` (${awayTotal}s total)`}
              </span>
              <span className="chip">Pauses of 1 min or more: {pauses.length}</span>
            </div>
            <p className="empty" style={{ marginBottom: 12 }}>
              These are signals, not proof. Candidates may paste their own snippets, check documentation, or think quietly.
            </p>

            <div className="replay-editor">
              <Editor
                height="100%"
                language={langNow}
                theme="vs-dark"
                value={codeNow}
                options={{
                  readOnly: true,
                  fontSize: 14,
                  minimap: { enabled: false },
                  scrollBeyondLastLine: false,
                  scrollbar: { alwaysConsumeMouseWheel: false },
                }}
              />
            </div>

            <div className="replay-controls">
              <button className="small" onClick={playing ? () => setPlaying(false) : startPlaying}>
                {playing ? 'Pause' : 'Play'}
              </button>
              <input
                type="range"
                min="0"
                max={events.length - 1}
                value={index}
                onChange={(e) => {
                  setPlaying(false)
                  setIndex(Number(e.target.value))
                }}
                style={{ flex: 1 }}
              />
              <span className="last-check">
                {formatTime(now)} / {formatTime(total)}
              </span>
            </div>

            <h3 style={{ marginTop: 16 }}>Key moments</h3>
            {moments.length === 0 && <p className="empty">No runs or signals yet.</p>}
            <div className="moments">
              {moments.map((m, k) => (
                <button
                  key={k}
                  className={`moment ${m.type === 'signal' ? 'signal' : ''}`}
                  onClick={() => {
                    setPlaying(false)
                    setIndex(m.i)
                  }}
                >
                  <strong>{formatTime(m.t - startTime)}</strong> {describe(m)}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  )
}