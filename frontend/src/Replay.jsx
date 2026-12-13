import { useState, useEffect } from 'react'
import Editor from '@monaco-editor/react'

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

  // Load the recording
  useEffect(() => {
    fetch(`http://localhost:3001/replay?roomId=${roomId}`)
      .then((res) => res.json())
      .then((data) => {
        setEvents(data.events)
        setIndex(Math.max(data.events.length - 1, 0))
        setLoading(false)
      })
  }, [roomId])

  // Play button: move forward one event at a time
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
  let codeNow = ''
  for (let i = index; i >= 0; i--) {
    if (events[i] && events[i].code !== undefined) {
      codeNow = events[i].code
      break
    }
  }

  const startTime = events.length ? events[0].t : 0
  const now = events[index] ? events[index].t - startTime : 0
  const total = events.length ? events[events.length - 1].t - startTime : 0

  // Key moments = every Run / Submit / problem switch
  const moments = events
    .map((e, i) => ({ ...e, i }))
    .filter((e) => e.type === 'run' || e.type === 'problem')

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
            <div className="replay-editor">
              <Editor
                height="100%"
                language="python"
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
            {moments.length === 0 && <p className="empty">No runs yet.</p>}
            <div className="moments">
              {moments.map((m) => (
                <button
                  key={m.i}
                  className="moment"
                  onClick={() => {
                    setPlaying(false)
                    setIndex(m.i)
                  }}
                >
                  <strong>{formatTime(m.t - startTime)}</strong>{' '}
                  {m.type === 'problem'
                    ? 'Problem changed'
                    : `${m.role} clicked ${m.mode}: passed ${m.passed} / ${m.total}`}
                </button>
              ))}
            </div>
          </>
        )}
      </div>
    </div>
  )
}