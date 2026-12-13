import { useState, useEffect, useRef } from 'react'
import Editor from '@monaco-editor/react'
import { io } from 'socket.io-client'
import Replay from './Replay'

const socket = io('http://localhost:3001')

const params = new URLSearchParams(window.location.search)
const roomId = params.get('room') || 'demo'
const role = params.get('role') || 'candidate'

// The name the code editor uses for each language
const EDITOR_LANGUAGE = { python: 'python', javascript: 'javascript' }

function App() {
  const [problemList, setProblemList] = useState([])
  const [languageList, setLanguageList] = useState([])
  const [problemId, setProblemId] = useState(null)
  const [language, setLanguage] = useState('python')
  const [problem, setProblem] = useState(null)
  const [code, setCode] = useState('')
  const [results, setResults] = useState([])
  const [loading, setLoading] = useState(false)
  const [lastRun, setLastRun] = useState('')
  const [summary, setSummary] = useState('')
  const [summaryLoading, setSummaryLoading] = useState(false)
  const [connected, setConnected] = useState(socket.connected)
  const [copied, setCopied] = useState(false)
  const [showReplay, setShowReplay] = useState(false)

  const codeRef = useRef('')
  const problemIdRef = useRef(null)
  const languageRef = useRef('python')
  codeRef.current = code
  problemIdRef.current = problemId
  languageRef.current = language

  const isInterviewer = role === 'interviewer'

  // Load the lists of problems and languages once
  useEffect(() => {
    fetch('http://localhost:3001/problems')
      .then((res) => res.json())
      .then(setProblemList)
    fetch('http://localhost:3001/languages')
      .then((res) => res.json())
      .then(setLanguageList)
  }, [])

  // Load the details whenever the room's problem changes
  useEffect(() => {
    if (!problemId) return
    fetch(`http://localhost:3001/problem?id=${problemId}`)
      .then((res) => res.json())
      .then(setProblem)
  }, [problemId])

  // Join the room and listen for updates
  useEffect(() => {
    function joinRoom() {
      socket.emit('join-room', {
        roomId,
        problemId: problemIdRef.current,
        language: languageRef.current,
        code: codeRef.current,
      })
    }
    function onConnect() {
      setConnected(true)
      joinRoom()
    }
    function onDisconnect() {
      setConnected(false)
    }
    function onRoomState(state) {
      setProblemId(state.problemId)
      setLanguage(state.language)
      setCode(state.code)
      setResults([])
      setLastRun('')
      setSummary('')
    }

    joinRoom()
    socket.on('connect', onConnect)
    socket.on('disconnect', onDisconnect)
    socket.on('room-state', onRoomState)
    socket.on('code-update', (newCode) => setCode(newCode))
    socket.on('results-update', (data) => {
      setResults(data.results)
      setLastRun(`${data.role} clicked ${data.mode}`)
    })

    return () => {
      socket.off('connect', onConnect)
      socket.off('disconnect', onDisconnect)
      socket.off('room-state', onRoomState)
      socket.off('code-update')
      socket.off('results-update')
    }
  }, [])

  // Candidate only: report leaving the page for 3 seconds or more
  useEffect(() => {
    if (role !== 'candidate') return
    let leftAt = null
    function onBlur() {
      leftAt = Date.now()
    }
    function onFocus() {
      if (leftAt === null) return
      const seconds = Math.round((Date.now() - leftAt) / 1000)
      leftAt = null
      if (seconds >= 3) socket.emit('integrity-signal', { roomId, kind: 'away', seconds })
    }
    window.addEventListener('blur', onBlur)
    window.addEventListener('focus', onFocus)
    return () => {
      window.removeEventListener('blur', onBlur)
      window.removeEventListener('focus', onFocus)
    }
  }, [])

  function handleTyping(value) {
    const newCode = value ?? ''
    setCode(newCode)
    socket.emit('code-change', { roomId, code: newCode })
  }

  function changeProblem(e) {
    const ok = window.confirm('Switch problem? The candidate code and results will reset.')
    if (ok) socket.emit('select-problem', { roomId, problemId: e.target.value })
  }

  function changeLanguage(e) {
    const ok = window.confirm('Switch language? Your code will be replaced by the starter code for the new language.')
    if (ok) socket.emit('select-language', { roomId, language: e.target.value })
  }

  // Candidate only: report big pastes that came from OUTSIDE the editor
  function handleEditorMount(editor) {
    if (role !== 'candidate') return
    editor.onDidPaste((e) => {
      const model = editor.getModel()
      const pasted = model.getValueInRange(e.range)
      if (pasted.trim().length < 20) return

      // What the editor held before the paste = everything except the pasted part
      const lastLine = model.getLineCount()
      const before =
        model.getValueInRange({
          startLineNumber: 1,
          startColumn: 1,
          endLineNumber: e.range.startLineNumber,
          endColumn: e.range.startColumn,
        }) +
        model.getValueInRange({
          startLineNumber: e.range.endLineNumber,
          startColumn: e.range.endColumn,
          endLineNumber: lastLine,
          endColumn: model.getLineMaxColumn(lastLine),
        })

      // If the same text was already in the editor, the candidate copied their own code
      if (before.includes(pasted.trim())) return

      socket.emit('integrity-signal', {
        roomId,
        kind: 'paste',
        lines: pasted.split('\n').length,
        chars: pasted.length,
      })
    })
  }

  async function judge(mode) {
    setLoading(true)
    setResults([])
    try {
      const response = await fetch('http://localhost:3001/judge', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ code, mode, problemId, language }),
      })
      const data = await response.json()
      setResults(data.results || [])
      setLastRun(`${role} clicked ${mode}`)
      socket.emit('share-results', { roomId, results: data.results || [], mode, role })
    } catch (err) {
      console.log('Judge failed', err)
    }
    setLoading(false)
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

  function copyInviteLink() {
    const otherRole = isInterviewer ? 'candidate' : 'interviewer'
    const link = `${window.location.origin}/?room=${roomId}&role=${otherRole}`
    navigator.clipboard.writeText(link)
    setCopied(true)
    setTimeout(() => setCopied(false), 1500)
  }

  if (!problem) return <p style={{ padding: 20 }}>Loading problem...</p>

  const passedCount = results.filter((r) => r.passed).length
  const allPassed = results.length > 0 && passedCount === results.length
  const languageLabel = (languageList.find((l) => l.id === language) || {}).label || language

  return (
    <div className="app">
      <header className="navbar">
        <div className="logo">
          Code<span>Room</span>
        </div>
        <div className="nav-right">
          <span className="badge">
            <span className={`dot ${connected ? 'on' : 'off'}`} />
            {connected ? 'Connected' : 'Reconnecting...'}
          </span>
          <span className="badge">Room: {roomId}</span>
          <span className="badge role">{isInterviewer ? 'Interviewer' : 'Candidate'}</span>
          <button className="small" onClick={copyInviteLink}>
            {copied ? 'Copied!' : isInterviewer ? 'Copy candidate link' : 'Copy interviewer link'}
          </button>
        </div>
      </header>

      {!isInterviewer && (
        <div className="notice-bar">
          Fair-play notice: this interview records your code, test runs, large pastes, and the times you leave this page. The
          interviewer sees these as signals, not as proof of anything.
        </div>
      )}

      <main className="main">
        <section className="left">
          <div className="card">
            <h3>Problem</h3>
            {isInterviewer && (
              <select className="select" value={problemId || ''} onChange={changeProblem}>
                {problemList.map((p) => (
                  <option key={p.id} value={p.id}>
                    {p.title}
                  </option>
                ))}
              </select>
            )}
            <h2>{problem.title}</h2>
            <p>{problem.description}</p>
          </div>

          {isInterviewer && (
            <div className="card">
              <h3>Interviewer tools</h3>
              <p className="empty">Watching live. The candidate's code appears on the right.</p>
              <div style={{ marginTop: 12 }}>
                <button className="primary" onClick={generateSummary} disabled={summaryLoading}>
                  {summaryLoading ? 'Writing summary...' : 'Generate AI summary'}
                </button>
                <button style={{ marginLeft: 8 }} onClick={() => setShowReplay(true)}>
                  Watch replay
                </button>
              </div>
              {summary && <div className="summary-box">{summary}</div>}
            </div>
          )}
        </section>

        <section className="right">
          <div className="card editor-card">
            <div className="editor-toolbar">
              <span className="lang">
                {isInterviewer ? (
                  `${languageLabel} · read-only`
                ) : (
                  <select className="select-small" value={language} onChange={changeLanguage}>
                    {languageList.map((l) => (
                      <option key={l.id} value={l.id}>
                        {l.label}
                      </option>
                    ))}
                  </select>
                )}
              </span>
              <div className="actions">
                <button onClick={() => judge('run')} disabled={loading}>
                  Run
                </button>
                <button className="success" onClick={() => judge('submit')} disabled={loading}>
                  Submit
                </button>
              </div>
            </div>
            <div className="editor-wrap">
              <Editor
                height="100%"
                language={EDITOR_LANGUAGE[language] || 'python'}
                theme="vs-dark"
                value={code}
                onChange={handleTyping}
                onMount={handleEditorMount}
                options={{
                  readOnly: isInterviewer,
                  fontSize: 15,
                  minimap: { enabled: false },
                  padding: { top: 12 },
                  scrollBeyondLastLine: false,
                  scrollbar: { alwaysConsumeMouseWheel: false },
                  quickSuggestions: false,
                  suggestOnTriggerCharacters: false,
                  parameterHints: { enabled: false },
                  wordBasedSuggestions: 'off',                  
                }}
              />
            </div>
          </div>

          <div className="card results-card">
            {loading && <p className="empty">Checking your code...</p>}

            {!loading && results.length === 0 && (
              <p className="empty">Click Run to test against the public examples, or Submit to run every test.</p>
            )}

            {results.length > 0 && (
              <>
                <div className="results-header">
                  <span className={`verdict ${allPassed ? 'pass' : 'fail'}`}>
                    {allPassed ? 'All tests passed' : `Passed ${passedCount} / ${results.length}`}
                  </span>
                  <span className="last-check">Last check: {lastRun}</span>
                </div>

                {results.map((r, i) => (
                  <div key={i} className={`test ${r.passed ? 'pass' : 'fail'}`}>
                    <div className="test-title">
                      Test {i + 1}: {r.passed ? 'Passed' : 'Failed'}
                      {r.hidden && <span className="hidden-tag">hidden</span>}
                    </div>
                    {!r.hidden && (
                      <pre>
                        Input:    {r.input}{'\n'}
                        Expected: {r.expected}{'\n'}
                        Got:      {r.actual}
                      </pre>
                    )}
                  </div>
                ))}
              </>
            )}
          </div>
        </section>
      </main>

      {showReplay && <Replay roomId={roomId} onClose={() => setShowReplay(false)} />}
    </div>
  )
}

export default App