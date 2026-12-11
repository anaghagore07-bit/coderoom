import { useState, useEffect } from 'react'
import Editor from '@monaco-editor/react'

function App() {
  const [problem, setProblem] = useState(null)
  const [code, setCode] = useState('')
  const [results, setResults] = useState([])
  const [loading, setLoading] = useState(false)

  // When the page opens, ask the backend for the problem
  useEffect(() => {
    fetch('http://localhost:3001/problem')
      .then((res) => res.json())
      .then((data) => {
        setProblem(data)
        setCode(data.starterCode)
      })
  }, [])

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
    setLoading(false)
  }

  if (!problem) return <p style={{ padding: 20 }}>Loading problem...</p>

  const passedCount = results.filter((r) => r.passed).length

  return (
    <div style={{ padding: 20 }}>
      <h1>CodeRoom</h1>

      <h2>{problem.title}</h2>
      <p>{problem.description}</p>

      <Editor
        height="300px"
        language="python"
        theme="vs-dark"
        value={code}
        onChange={(value) => setCode(value ?? '')}
      />

      <div style={{ marginTop: 12, display: 'flex', gap: 8 }}>
        <button onClick={() => judge('run')} disabled={loading}>Run</button>
        <button onClick={() => judge('submit')} disabled={loading}>Submit</button>
      </div>

      {loading && <p>Checking...</p>}

      {results.length > 0 && (
        <div>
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