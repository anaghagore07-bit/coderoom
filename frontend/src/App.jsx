import { useState, useEffect } from 'react'
import Editor from '@monaco-editor/react'
import { io } from 'socket.io-client'

// Open the "phone line" to the backend
const socket = io('http://localhost:3001')

// Read the room name and role from the link, like ?room=test1&role=candidate
const params = new URLSearchParams(window.location.search)
const roomId = params.get('room') || 'demo'
const role = params.get('role') || 'candidate'

function App() {
  const [problem, setProblem] = useState(null)
  const [code, setCode] = useState('')
  const [results, setResults] = useState([])
  const [loading, setLoading] = useState(false)
  const [lastRun, setLastRun] = useState('')
  const [summary, setSummary] = useState('')
  const [summaryLoading, setSummaryLoading] = useState(false)

  // Load the problem when the page opens
  useEffect(() => {
    fetch('http://localhost:3001/problem')
      .then((res) => res.json())
      .then((data) => {
        setProblem(data)
        // Only use starter code if the room didn't already send us code
        setCode((current) => current || data.starterCode)
      })
  }, [])

  // Join the room and listen for code and results from the other person
    useEffect(() => {
    function joinRoom() {
      socket.emit('join-room', roomId)
    }
    joinRoom()
    socket.on('connect', joinRoom)
    socket.on('code-update', (newCode) => setCode(newCode))
    socket.on('results-update', (data) => {
      setResults(data.results)
      setLastRun(`${data.role} clicked ${data.mode}`)
    })
    return () => {
      socket.off('connect', joinRoom)
      socket.off('code-update')
      socket.off('results-update')
    }
  }, [])

  function handleTyping(value) {
    const newCode = value ?? ''
    setCode(newCode)
    socket.emit('code-change', { roomId, code: newCode })
  }

  async function judge(mode) {
    setLoading(true)
    setResults([])
    const response = await fetch('http://localhost:3001/judge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code, mode }),
    })
    const data = await response.json()
    setResults(data.results)
    setLastRun(`${role} clicked ${mode}`)
    setLoading(false)
    socket.emit('share-results', { roomId, results: data.results, mode, role })
  }
    async function generateSummary() {
    setSummaryLoading(true)
    setSummary('')
    const response = await fetch('http://localhost:3001/summary', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ roomId }),
    })
    const data = await response.json()
    setSummary(data.summary)
    setSummaryLoading(false)
  }
  if (!problem) return <p style={{ padding: 20 }}>Loading problem...</p>

  const passedCount = results.filter((r) => r.passed).length
  const isInterviewer = role === 'interviewer'

  return (
    <div style={{ padding: 20 }}>
      <h1>CodeRoom</h1>
      <p style={{ color: '#aaa' }}>
        Room: <strong>{roomId}</strong> · You are the <strong>{role}</strong>
        {isInterviewer && ' (watching only)'}
      </p>

      <h2>{problem.title}</h2>
      <p>{problem.description}</p>

      <Editor
        height="300px"
        language="python"
        theme="vs-dark"
        value={code}
        onChange={handleTyping}
        options={{ readOnly: isInterviewer }}
      />

      <div style={{ marginTop: 12, display: 'flex', gap: 8 }}>
        <button onClick={() => judge('run')} disabled={loading}>Run</button>
        <button onClick={() => judge('submit')} disabled={loading}>Submit</button>
      </div>

      {loading && <p>Checking...</p>}
            {isInterviewer && (
        <div style={{ marginTop: 16 }}>
          <button onClick={generateSummary} disabled={summaryLoading}>
            {summaryLoading ? 'Writing summary...' : '🤖 Generate AI summary'}
          </button>
          {summary && (
            <pre style={{ background: '#111', padding: 12, marginTop: 8, whiteSpace: 'pre-wrap' }}>
              {summary}
            </pre>
          )}
        </div>
      )}

      {results.length > 0 && (
        <div>
          <p style={{ color: '#aaa' }}>Last check: {lastRun}</p>
          <h3>
            Passed {passedCount} / {results.length}
          </h3>
          {results.map((r, i) => (
            <div
              key={i}
              style={{
                background: '#111',
                padding: 12,
                marginBottom: 8,
                borderLeft: `4px solid ${r.passed ? 'limegreen' : 'red'}`,
              }}
            >
              <strong>
                Test {i + 1}: {r.passed ? '✅ Passed' : '❌ Failed'}
                {r.hidden && ' (hidden)'}
              </strong>
              {!r.hidden && (
                <pre style={{ margin: '8px 0 0' }}>
                  Input:    {r.input}{'\n'}
                  Expected: {r.expected}{'\n'}
                  Got:      {r.actual}
                </pre>
              )}
            </div>
          ))}
        </div>
      )}
    </div>
  )
}

export default App