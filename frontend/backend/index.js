const express = require('express')
const cors = require('cors')
const { execFile } = require('child_process')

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
function runPython(code, input) {
  return new Promise((resolve) => {
    const child = execFile(
      'python',
      ['-c', code],
      { timeout: 5000, maxBuffer: 64 * 1024 },
      (error, stdout, stderr) => {
        if (error && error.code === 'ERR_CHILD_PROCESS_STDIO_MAXBUFFER') {
          return resolve({ status: 'Output limit exceeded', stdout: '', stderr: '' })
        }
        if (error && error.killed) {
          return resolve({ status: 'Time limit exceeded', stdout: '', stderr: '' })
        }
        if (error) {
          return resolve({ status: 'Error', stdout, stderr })
        }
        resolve({ status: 'OK', stdout, stderr })
      }
    )
    child.stdin.on('error', () => {}) // ignore if the program exits before reading input
    child.stdin.write(input)
    child.stdin.end()
  })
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

  const results = []
  for (const test of tests) {
    const result = await runPython(code, test.input)
    const actual = result.stdout.trim()
    const passed = result.status === 'OK' && actual === test.expected

    if (test.hidden) {
      results.push({ hidden: true, passed })
    } else {
      results.push({
        hidden: false,
        passed,
        input: test.input,
        expected: test.expected,
        actual: result.status === 'OK' ? actual : result.status + '\n' + result.stderr,
      })
    }
  }

  res.json({ results })
})

app.listen(3001, () => {
  console.log('Backend running on http://localhost:3001')
})