require('dotenv').config({ quiet: true })
const express = require('express')
const cors = require('cors')
const { execFile } = require('child_process')
const crypto = require('crypto')
const http = require('http')
const { Server } = require('socket.io')
const { Queue, Worker, QueueEvents } = require('bullmq')
const { generateSummary } = require('./summary')

const app = express()
app.use(cors())
app.use(express.json())

// ---- Languages ----
// Each language has its own Docker image and its own run command
const LANGUAGES = {
  python: {
    label: 'Python 3',
    image: 'python:3.12-slim',
    file: 'main.py',
    run: 'timeout 5 python /tmp/main.py',
    memory: '128m',
    cpus: '0.5',
  },
  javascript: {
    label: 'JavaScript (Node 20)',
    image: 'node:20-slim',
    file: 'main.js',
    run: 'timeout 5 node /tmp/main.js',
    memory: '192m',
    cpus: '0.5',
  },
}

// ---- Problems ----
const problems = [
  {
    id: 'add-two-numbers',
    title: 'Add Two Numbers',
    description: 'Read two numbers from one line, separated by a space. Print their sum.',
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
    tests: [
      { input: '3 9 2', expected: '9', hidden: false },
      { input: '-5 -2 -9', expected: '-2', hidden: false },
      { input: '7', expected: '7', hidden: true },
      { input: '100 2000 300', expected: '2000', hidden: true },
    ],
  },
]

// ---- Starter code for each problem and language ----
const starters = {
  'add-two-numbers': {
    python: 'a, b = map(int, input().split())\n# print the sum below\n',
    javascript: "const [a, b] = require('fs').readFileSync(0, 'utf8').trim().split(' ').map(Number)\n// print the sum below\n",
  },
  'reverse-string': {
    python: 's = input()\n# print the reversed string below\n',
    javascript: "const s = require('fs').readFileSync(0, 'utf8').trim()\n// print the reversed string below\n",
  },
  palindrome: {
    python: 's = input().strip()\n# print YES or NO below\n',
    javascript: "const s = require('fs').readFileSync(0, 'utf8').trim()\n// print YES or NO below\n",
  },
  fizzbuzz: {
    python: 'n = int(input())\n# print the lines below\n',
    javascript: "const n = parseInt(require('fs').readFileSync(0, 'utf8').trim())\n// print the lines below\n",
  },
  maximum: {
    python: 'nums = list(map(int, input().split()))\n# print the largest number below\n',
    javascript: "const nums = require('fs').readFileSync(0, 'utf8').trim().split(' ').map(Number)\n// print the largest number below\n",
  },
}

function getProblem(id) {
  return problems.find((p) => p.id === id) || problems[0]
}

function getStarter(problemId, language) {
  const lang = LANGUAGES[language] ? language : 'python'
  return (starters[problemId] && starters[problemId][lang]) || starters['add-two-numbers'][lang]
}

// ---- Room memory ----
const roomProblem = {} // which problem each room is on
const roomLanguage = {} // which language each room is using
const roomCode = {} // latest code in each room
const roomHistory = {} // every Run/Submit in each room
const roomEvents = {} // the full recording of each room

function logEvent(roomId, event) {
  roomEvents[roomId] = roomEvents[roomId] || []
  if (roomEvents[roomId].length >= 5000) return // safety limit
  roomEvents[roomId].push({ t: Date.now(), ...event })
}

// ---- Runs code inside a locked Docker container ----
function runCode(language, code, input) {
  return new Promise((resolve) => {
    const lang = LANGUAGES[language] || LANGUAGES.python
    const name = 'coderoom-' + crypto.randomUUID()
    const codeB64 = Buffer.from(code, 'utf8').toString('base64')

    // 1) write the code to a file inside the container  2) compile/run it
    const command = `printf %s "$CODE_B64" | base64 -d > /tmp/${lang.file} && ${lang.run}`

    const args = [
      'run', '--rm', '-i',
      '--name', name,
      '--network', 'none',        // no internet
      '--memory', lang.memory,    // memory limit
      '--cpus', lang.cpus,        // CPU limit
      '--pids-limit', '64',       // can't start too many processes
      '--read-only',              // can't write files...
      '--tmpfs', '/tmp:rw,exec,size=64m', // ...except a small temporary folder
      '--cap-drop', 'ALL',        // removes extra powers
      '--security-opt', 'no-new-privileges',
      '-e', 'CODE_B64=' + codeB64,
      lang.image,
      'sh', '-c', command,
    ]

    const child = execFile(
      'docker',
      args,
      { timeout: 30000, maxBuffer: 64 * 1024 },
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
    return await runCode(job.data.language, job.data.code, job.data.input)
  },
  { connection: redisConnection, concurrency: 4 }
)

async function runInQueue(language, code, input) {
  const job = await judgeQueue.add(
    'run',
    { language, code, input },
    { removeOnComplete: { age: 60 }, removeOnFail: { age: 60 } }
  )
  return await job.waitUntilFinished(queueEvents, 300000)
}

// ---- Routes ----
// The languages that can be chosen
app.get('/languages', (req, res) => {
  res.json(Object.entries(LANGUAGES).map(([id, l]) => ({ id, label: l.label })))
})

// List of problems (just names)
app.get('/problems', (req, res) => {
  res.json(problems.map((p) => ({ id: p.id, title: p.title })))
})

// One problem (never sends hidden tests!)
app.get('/problem', (req, res) => {
  const p = getProblem(req.query.id)
  res.json({ id: p.id, title: p.title, description: p.description })
})

// Check the code against the tests
app.post('/judge', async (req, res) => {
  try {
    const { code, mode, problemId, language } = req.body
    if (typeof code !== 'string' || code.length > 20000) {
      return res.status(400).json({ error: 'Code is missing or too long' })
    }
    const lang = LANGUAGES[language] ? language : 'python'
    const problem = getProblem(problemId)
    const tests = mode === 'submit' ? problem.tests : problem.tests.filter((t) => !t.hidden)

    const results = await Promise.all(
      tests.map(async (test) => {
        const result = await runInQueue(lang, code, test.input)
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
  const problem = getProblem(roomProblem[roomId])
  const summary = await generateSummary({
    problemTitle: problem.title,
    problemDescription: problem.description,
    finalCode: roomCode[roomId] || '',
    events: roomEvents[roomId] || [],
  })
  res.json({ summary })
})

// ---- Live rooms ----
const server = http.createServer(app)
const io = new Server(server, { cors: { origin: '*' } })

io.on('connection', (socket) => {
  // Someone opened a room link (they also tell us what they currently have,
  // so the room can rebuild itself after a backend restart)
  socket.on('join-room', ({ roomId, problemId, language, code }) => {
    socket.join(roomId)

    if (roomProblem[roomId] === undefined && roomCode[roomId] === undefined && problemId && code) {
      roomProblem[roomId] = problemId
      roomLanguage[roomId] = LANGUAGES[language] ? language : 'python'
      roomCode[roomId] = code
    }

    const pid = getProblem(roomProblem[roomId]).id
    const lang = roomLanguage[roomId] || 'python'
    socket.emit('room-state', {
      problemId: pid,
      language: lang,
      code: roomCode[roomId] ?? getStarter(pid, lang),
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
    const lang = roomLanguage[roomId] || 'python'
    roomProblem[roomId] = p.id
    roomCode[roomId] = getStarter(p.id, lang)
    roomHistory[roomId] = []
    logEvent(roomId, { type: 'problem', problemId: p.id, language: lang, code: roomCode[roomId] })
    io.to(roomId).emit('room-state', { problemId: p.id, language: lang, code: roomCode[roomId] })
  })

  // Someone picked a different language
  socket.on('select-language', ({ roomId, language }) => {
    if (!LANGUAGES[language]) return
    const pid = getProblem(roomProblem[roomId]).id
    roomProblem[roomId] = pid
    roomLanguage[roomId] = language
    roomCode[roomId] = getStarter(pid, language)
    logEvent(roomId, { type: 'language', language, code: roomCode[roomId] })
    io.to(roomId).emit('room-state', { problemId: pid, language, code: roomCode[roomId] })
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