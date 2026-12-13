require('dotenv').config()
const express = require('express')
const cors = require('cors')
const { execFile } = require('child_process')
const crypto = require('crypto')
const http = require('http')
const { Server } = require('socket.io')
const { Queue, Worker, QueueEvents } = require('bullmq')

const app = express()
app.use(cors())
app.use(express.json())

// ---- Problems ----
const problems = [
  {
    id: 'add-two-numbers',
    title: 'Add Two Numbers',
    description: 'Read two numbers from one line, separated by a space. Print their sum.',
    starterCode: 'a, b = map(int, input().split())\n# print the sum below\n',
    tests: [
      { input: '2 3', expected: '5', hidden: false },
      { input: '10 20', expected: '30', hidden: false },
      { input: '-5 5', expected: '0', hidden: true },
      { input: '1000000 2000000', expected: '3000000', hidden: true },
    ],
  },
  {
    id: 'reverse-string',
    title: 'Reverse a String',
    description: 'Read one word from the input. Print it backwards.',
    starterCode: 's = input()\n# print the reversed string below\n',
    tests: [
      { input: 'hello', expected: 'olleh', hidden: false },
      { input: 'CodeRoom', expected: 'mooRedoC', hidden: false },
      { input: 'a', expected: 'a', hidden: true },
      { input: '12345', expected: '54321', hidden: true },
    ],
  },
  {
    id: 'palindrome',
    title: 'Palindrome Check',
    description: 'Read one word. Print YES if it reads the same forwards and backwards, otherwise print NO.',
    starterCode: 's = input().strip()\n# print YES or NO below\n',
    tests: [
      { input: 'madam', expected: 'YES', hidden: false },
      { input: 'hello', expected: 'NO', hidden: false },
      { input: 'racecar', expected: 'YES', hidden: true },
      { input: 'ab', expected: 'NO', hidden: true },
    ],
  },
  {
    id: 'fizzbuzz',
    title: 'FizzBuzz',
    description:
      'Read a number n. For every number from 1 to n, print it on its own line. But print Fizz if it is divisible by 3, Buzz if divisible by 5, and FizzBuzz if divisible by both.',
    starterCode: 'n = int(input())\n# print the lines below\n',
    tests: [
      { input: '5', expected: ['1', '2', 'Fizz', '4', 'Buzz'].join('\n'), hidden: false },
      {
        input: '15',
        expected: ['1', '2', 'Fizz', '4', 'Buzz', 'Fizz', '7', '8', 'Fizz', 'Buzz', '11', 'Fizz', '13', '14', 'FizzBuzz'].join('\n'),
        hidden: false,
      },
      { input: '1', expected: '1', hidden: true },
      {
        input: '10',
        expected: ['1', '2', 'Fizz', '4', 'Buzz', 'Fizz', '7', '8', 'Fizz', 'Buzz'].join('\n'),
        hidden: true,
      },
    ],
  },
  {
    id: 'maximum',
    title: 'Largest Number',
    description: 'Read numbers from one line, separated by spaces. Print the largest one.',
    starterCode: 'nums = list(map(int, input().split()))\n# print the largest number below\n',
    tests: [
      { input: '3 9 2', expected: '9', hidden: false },
      { input: '-5 -2 -9', expected: '-2', hidden: false },
      { input: '7', expected: '7', hidden: true },
      { input: '100 2000 300', expected: '2000', hidden: true },
    ],
  },
]

function getProblem(id) {
  return problems.find((p) => p.id === id) || problems[0]
}

// ---- Room memory ----
const roomProblem = {} // which problem each room is on
const roomCode = {} // latest code in each room
const roomHistory = {} // every Run/Submit in each room
const roomEvents = {} // the full recording of each room

function logEvent(roomId, event) {
  roomEvents[roomId] = roomEvents[roomId] || []
  if (roomEvents[roomId].length >= 5000) return // safety limit
  roomEvents[roomId].push({ t: Date.now(), ...event })
}

// ---- Runs Python inside a locked Docker container ----
function runPython(code, input) {
  return new Promise((resolve) => {
    const name = 'coderoom-' + crypto.randomUUID()

    const args = [
      'run', '--rm', '-i',
      '--name', name,
      '--network', 'none',
      '--memory', '128m',
      '--cpus', '0.5',
      '--pids-limit', '64',
      '--read-only',
      '--cap-drop', 'ALL',
      '--security-opt', 'no-new-privileges',
      'python:3.12-slim',
      'timeout', '5', 'python', '-c', code,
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

const judgeQueue = new Queue('judge', { connection: redisConnection })
const queueEvents = new QueueEvents('judge', { connection: redisConnection })
judgeQueue.setMaxListeners(0)
queueEvents.setMaxListeners(0)

// 4 jobs run at the same time, the rest wait in line
new Worker(
  'judge',
  async (job) => {
    return await runPython(job.data.code, job.data.input)
  },
  { connection: redisConnection, concurrency: 4 }
)

async function runInQueue(code, input) {
  const job = await judgeQueue.add(
    'run',
    { code, input },
    { removeOnComplete: { age: 60 }, removeOnFail: { age: 60 } }
  )
  return await job.waitUntilFinished(queueEvents, 300000)
}

// ---- Routes ----
// List of problems (just names)
app.get('/problems', (req, res) => {
  res.json(problems.map((p) => ({ id: p.id, title: p.title })))
})

// One problem (never sends hidden tests!)
app.get('/problem', (req, res) => {
  const p = getProblem(req.query.id)
  res.json({ id: p.id, title: p.title, description: p.description, starterCode: p.starterCode })
})

// Check the code against the tests
app.post('/judge', async (req, res) => {
  try {
    const { code, mode, problemId } = req.body
    const problem = getProblem(problemId)
    const tests = mode === 'submit' ? problem.tests : problem.tests.filter((t) => !t.hidden)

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
  } catch (err) {
    console.log('Judge failed:', err.message)
    res.status(500).json({ error: 'Judging failed' })
  }
})
// Send the recording of a room
app.get('/replay', (req, res) => {
  res.json({ events: roomEvents[req.query.roomId] || [] })
})
// AI summary
app.post('/summary', async (req, res) => {
  const { roomId } = req.body
  const history = roomHistory[roomId] || []
  const finalCode = roomCode[roomId]
  const problem = getProblem(roomProblem[roomId])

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
        model: 'openai/gpt-oss-20b',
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

io.on('connection', (socket) => {
  // Someone opened a room link (they also tell us what they currently have,
  // so the room can rebuild itself after a backend restart)
  socket.on('join-room', ({ roomId, problemId, code }) => {
    socket.join(roomId)

    if (roomProblem[roomId] === undefined && roomCode[roomId] === undefined && problemId && code) {
      roomProblem[roomId] = problemId
      roomCode[roomId] = code
    }

    const pid = getProblem(roomProblem[roomId]).id
    socket.emit('room-state', {
      problemId: pid,
      code: roomCode[roomId] ?? getProblem(pid).starterCode,
    })
  })

  // Someone typed
  socket.on('code-change', ({ roomId, code }) => {
    if (roomCode[roomId] !== code) logEvent(roomId, { type: 'code', code })
    roomCode[roomId] = code
    socket.to(roomId).emit('code-update', code)
  })

  // The interviewer picked a different problem
  socket.on('select-problem', ({ roomId, problemId }) => {
    const p = getProblem(problemId)
    roomProblem[roomId] = p.id
    roomCode[roomId] = p.starterCode
    roomHistory[roomId] = []
    logEvent(roomId, { type: 'problem', problemId: p.id, code: p.starterCode })
    io.to(roomId).emit('room-state', { problemId: p.id, code: p.starterCode })
  })

  // Someone ran or submitted
  socket.on('share-results', ({ roomId, results, mode, role }) => {
    console.log('share-results from', role, 'in room', roomId)
    roomHistory[roomId] = roomHistory[roomId] || []
    roomHistory[roomId].push({ results, mode, role })
    logEvent(roomId, {
      type: 'run',
      mode,
      role,
      passed: results.filter((r) => r.passed).length,
      total: results.length,
    })
    socket.to(roomId).emit('results-update', { results, mode, role })
  })
    // Signals sent by the candidate's page (pasting, leaving the page)
  socket.on('integrity-signal', ({ roomId, kind, lines, chars, seconds }) => {
    logEvent(roomId, { type: 'signal', kind, lines, chars, seconds })
  })
})

server.listen(3001, () => {
  console.log('Backend running on http://localhost:3001')
})