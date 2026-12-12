require('dotenv').config()
const express = require('express')
const cors = require('cors')
const { execFile } = require('child_process')
const crypto = require('crypto')
const { Queue, Worker, QueueEvents } = require('bullmq')
const http = require('http')
const { Server } = require('socket.io')

const app = express()
app.use(cors())
app.use(express.json())

// One problem for now. Later these will live in a database.
const problem = {
  title: 'Add Two Numbers',
  description: 'Read two numbers from one line, separated by a space. Print their sum.',
  starterCode: 'a, b = map(int, input().split())\n# print the sum below\n',
  tests: [
    { input: '2 3', expected: '5', hidden: false },
    { input: '10 20', expected: '30', hidden: false },
    { input: '-5 5', expected: '0', hidden: true },
    { input: '1000000 2000000', expected: '3000000', hidden: true },
  ],
}

// Runs Python code with some input, and reports what happened
// Runs Python code inside a locked Docker container
function runPython(code, input) {
  return new Promise((resolve) => {
    const name = 'coderoom-' + crypto.randomUUID()

    const args = [
      'run', '--rm', '-i',
      '--name', name,
      '--network', 'none',        // no internet
      '--memory', '128m',         // max 128 MB of memory
      '--cpus', '0.5',            // half a CPU
      '--pids-limit', '64',       // can't start too many processes
      '--read-only',              // can't write files
      '--cap-drop', 'ALL',        // removes extra powers
      '--security-opt', 'no-new-privileges',
      'python:3.12-slim',
      'timeout', '5', 'python', '-c', code, // stop after 5 seconds
    ]

    const child = execFile(
      'docker',
      args,
      { timeout: 15000, maxBuffer: 64 * 1024 },
      (error, stdout, stderr) => {
        if (error && error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
          execFile('docker', ['rm', '-f', name], () => {})
          return resolve({ status: 'Output limit exceeded', stdout: '', stderr: '' })
        }
        if (error && error.killed) {
          // backup: Node's own timer fired, so destroy the container
          execFile('docker', ['rm', '-f', name], () => {})
          return resolve({ status: 'Time limit exceeded', stdout: '', stderr: '' })
        }
        if (error && error.code === 124) {
          return resolve({ status: 'Time limit exceeded', stdout: '', stderr: '' })
        }
        if (error && error.code === 137) {
          return resolve({ status: 'Memory limit exceeded', stdout: '', stderr: '' })
        }
        if (error) {
          return resolve({ status: 'Error', stdout, stderr })
        }
        resolve({ status: 'OK', stdout, stderr })
      }
    )
    child.stdin.on('error', () => {})
    child.stdin.write(input)
    child.stdin.end()
  })
}


// ---- Job queue ----
const redisConnection = { host: '127.0.0.1', port: 6379 }

// The waiting line
const judgeQueue = new Queue('judge', { connection: redisConnection })
const queueEvents = new QueueEvents('judge', { connection: redisConnection })
judgeQueue.setMaxListeners(0)
queueEvents.setMaxListeners(0)

// The workers: 4 jobs can run at the same time, the rest wait in line
new Worker(
  'judge',
  async (job) => {
    return await runPython(job.data.code, job.data.input)
  },
  { connection: redisConnection, concurrency: 4 }
)

// Put one test in the line, then wait for its result
async function runInQueue(code, input) {
  const job = await judgeQueue.add(
    'run',
    { code, input },
    { removeOnComplete: { age: 60 }, removeOnFail: { age: 60 } }
  )
  return await job.waitUntilFinished(queueEvents, 300000)
}

// Send the problem to the website (without hidden tests!)
app.get('/problem', (req, res) => {
  res.json({
    title: problem.title,
    description: problem.description,
    starterCode: problem.starterCode,
  })
})

// Check the code against test cases
app.post('/judge', async (req, res) => {
  const { code, mode } = req.body
  const tests = mode === 'submit' ? problem.tests : problem.tests.filter((t) => !t.hidden)

  // Start every test at the same time, then wait for all of them
  const results = await Promise.all(
    tests.map(async (test) => {
      const result = await runInQueue(code, test.input)
      const actual = result.stdout.trim()
      const passed = result.status === 'OK' && actual === test.expected

      if (test.hidden) {
        return { hidden: true, passed }
      }
      return {
        hidden: false,
        passed,
        input: test.input,
        expected: test.expected,
        actual: result.status === 'OK' ? actual : result.status + '\n' + result.stderr,
      }
    })
  )

  res.json({ results })
})

// ---- AI summary ----
const roomHistory = {} // remembers every Run/Submit in each room

app.post('/summary', async (req, res) => {
  const { roomId } = req.body
  const history = roomHistory[roomId] || []
  const finalCode = roomCode[roomId]

  if (!finalCode || history.length === 0) {
    return res.json({ summary: 'Nothing to summarize yet. The candidate has not run or submitted any code.' })
  }

  const evidence = history
    .map((h, i) => {
      const passed = h.results.filter((r) => r.passed).length
      return `Attempt ${i + 1}: ${h.role} clicked ${h.mode}, passed ${passed} of ${h.results.length} tests`
    })
    .join('\n')

  const prompt = `You are helping a technical interviewer. Write a short report about this coding interview.

Problem: ${problem.title} - ${problem.description}

Candidate's final code:
${finalCode}

Run and submit history:
${evidence}

Write 4 short sections:
1. What the candidate did
2. Test results
3. Code quality (readability, correctness, edge cases)
4. Questions the interviewer could ask next

Rules: use only the evidence above. Do NOT say whether to hire or reject the candidate. Keep it under 200 words.`

  try {
    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
      },
      body: JSON.stringify({
        model: 'openai/gpt-oss-safeguard-20b',
        messages: [{ role: 'user', content: prompt }],
      }),
    })
    const data = await response.json()
    if (!response.ok) {
      console.log('Groq error:', data)
      return res.json({ summary: 'AI error: ' + (data.error?.message || 'unknown') })
    }
    res.json({ summary: data.choices[0].message.content })
  } catch (err) {
    console.log('Summary failed:', err)
    res.json({ summary: 'Could not reach the AI service.' })
  }
})

// ---- Live rooms ----
const server = http.createServer(app)
const io = new Server(server, { cors: { origin: '*' } })

const roomCode = {} // remembers the latest code in each room

io.on('connection', (socket) => {
  // Someone opened a room link
  socket.on('join-room', (roomId) => {
    socket.join(roomId)
    if (roomCode[roomId] !== undefined) {
      socket.emit('code-update', roomCode[roomId])
    }
  })

  // Someone typed: save it and tell everyone else in the room
  socket.on('code-change', ({ roomId, code }) => {
    roomCode[roomId] = code
    socket.to(roomId).emit('code-update', code)
  })

  // Someone ran or submitted: show the results to everyone else in the room
    socket.on('share-results', ({ roomId, results, mode, role }) => {
    console.log('share-results from', role, 'in room', roomId)
    roomHistory[roomId] = roomHistory[roomId] || []
    roomHistory[roomId].push({ results, mode, role })
    socket.to(roomId).emit('results-update', { results, mode, role })
  })
})

server.listen(3001, () => {
  console.log('Backend running on http://localhost:3001')
})