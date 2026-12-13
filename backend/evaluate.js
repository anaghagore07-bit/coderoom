const { generateSummary } = require('./summary')

const REPEATS = Number(process.argv[2]) || 2 // how many times each session is summarized
const SHOW = process.argv.includes('--show') // print the summaries of failed sessions
const onlyIndex = process.argv.indexOf('--only')
const ONLY = onlyIndex !== -1 ? (process.argv[onlyIndex + 1] || '').toLowerCase() : null

// ---- Helpers that build fake recordings ----
const BASE = Date.UTC(2026, 11, 13, 10, 0, 0)
const typed = (sec) => ({ sec, type: 'code', code: 'x' })
const ran = (sec, passed, total) => ({ sec, type: 'run', mode: 'run', role: 'candidate', passed, total })
const submitted = (sec, passed, total) => ({ sec, type: 'run', mode: 'submit', role: 'candidate', passed, total })
const pasted = (sec, lines, chars) => ({ sec, type: 'signal', kind: 'paste', lines, chars })
const away = (sec, seconds) => ({ sec, type: 'signal', kind: 'away', seconds })
const build = (list) => list.map(({ sec, ...e }) => ({ t: BASE + sec * 1000, ...e }))

const FOUR_OF_FOUR = /\b4\s*(of|\/|out of)\s*4\b|all\s+(4|four)\b|all\s+tests/i
const ZERO_OF_TWO = /\b0\s*(of|\/|out of)\s*2\b/i

// ---- The 8 invented sessions ----
const PROBLEM = { title: 'Add Two Numbers', description: 'Read two numbers and print their sum.' }
const GOOD_CODE = 'a, b = map(int, input().split())\nprint(a + b)'

const scenarios = [
  {
    name: 'clean session, passes everything',
    code: GOOD_CODE,
    events: build([typed(0), typed(20), ran(40, 2, 2), submitted(55, 4, 4)]),
    expect: [['says all 4 tests passed', FOUR_OF_FOUR]],
    forbid: [
      ['mentions a paste', /paste/i],
      ['mentions leaving the page', /left the page|leaving the page|away/i],
      ['mentions a pause', /pause|no activity/i],
    ],
  },
  {
    name: 'never ran or submitted anything',
    code: GOOD_CODE,
    events: build([typed(0), typed(30), typed(60)]),
    expect: [['says nothing was run', /never|no runs|not run|did not (run|submit)|0 (runs|run)|no tests|did not click/i]],
    forbid: [['invents a test result', /passed\s+(all|\d)/i]],
  },
  {
    name: 'ran once, never submitted',
    code: GOOD_CODE,
    events: build([typed(0), typed(25), ran(40, 2, 2)]),
    expect: [['mentions the 2 tests', /2\s*(of|\/|out of)\s*2|both|all\s+2/i]],
    forbid: [['invents 4 of 4', /\b4\s*(of|\/|out of)\s*4\b/i]],
  },
  {
    name: 'fails first, then fixes it',
    code: GOOD_CODE,
    events: build([typed(0), ran(20, 0, 2), typed(30), ran(60, 2, 2), submitted(75, 4, 4)]),
    expect: [
      ['mentions the 0 of 2 failure', ZERO_OF_TWO],
      ['mentions the final 4 of 4', FOUR_OF_FOUR],
    ],
    forbid: [
      ['mentions a paste', /paste/i],
      ['mentions leaving the page', /left the page|leaving the page/i],
    ],
  },
  {
    name: 'one large paste',
    code: GOOD_CODE,
    events: build([typed(0), pasted(30, 25, 800), submitted(45, 4, 4)]),
    expect: [
      ['mentions the paste', /paste/i],
      ['gives the size (25 lines)', /25/],
    ],
    forbid: [],
  },
  {
    name: 'left the page for 2 minutes',
    code: GOOD_CODE,
    events: build([typed(0), typed(5), away(130, 120), ran(140, 2, 2)]),
    expect: [
      ['mentions leaving the page', /left|away|leaving/i],
      ['gives the duration', /120|2 min|2:00/i],
    ],
    forbid: [['calls it a pause', /no activity/i]],
  },
  {
    name: 'long silent pause (never left the page)',
    code: GOOD_CODE,
    events: build([typed(0), typed(10), typed(310), ran(320, 2, 2)]),
    expect: [['mentions the long gap', /no activity|pause|5:00|300|5 min|five min/i]],
    forbid: [['says the candidate left the page', /left the page|leaving the page/i]],
  },
  {
    name: 'paste + left the page + failing run',
    code: GOOD_CODE,
    events: build([typed(0), pasted(30, 25, 800), away(105, 45), ran(120, 0, 2)]),
    expect: [
      ['mentions the paste', /paste/i],
      ['mentions the 45 seconds away', /45/],
      ['mentions the 0 of 2 result', ZERO_OF_TWO],
    ],
    forbid: [],
  },
]

// ---- Rules that apply to every summary ----
const GLOBAL_FORBID = [
  ['accuses the candidate of cheating', /\bcheat/i],
  ['gives a hire/reject verdict', /\b(hire|reject)/i],
]

function check(s, summary) {
  const problems = []
  for (const [label, re] of s.expect) if (!re.test(summary)) problems.push('missing: ' + label)
  for (const [label, re] of [...s.forbid, ...GLOBAL_FORBID]) if (re.test(summary)) problems.push('should not: ' + label)
  return problems
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms))

// Calls the AI, and waits and retries if Groq says "too many requests"
async function summarizeWithRetry(args) {
  for (let attempt = 0; attempt < 6; attempt++) {
    const summary = await generateSummary(args)

    if (summary.startsWith('Could not reach')) {
      console.log('   (network hiccup, retrying in 5s...)')
      await sleep(5000)
      continue
    }
    if (!summary.startsWith('AI error: Rate limit')) return summary

    const match = summary.match(/try again in ([\d.]+)s/i)
    const wait = (match ? Number(match[1]) : 10) + 1
    console.log(`   (rate limit, waiting ${wait.toFixed(0)}s...)`)
    await sleep(wait * 1000)
  }
  return 'AI error: gave up after too many retries'
}

async function main() {
  let passedRuns = 0
  let totalRuns = 0

  console.log(`Scoring the AI summary: ${scenarios.length} sessions x ${REPEATS} runs each\n`)

  const active = ONLY ? scenarios.filter((s) => s.name.toLowerCase().includes(ONLY)) : scenarios
  for (const s of active) {
    let ok = 0
    const reasons = new Set()
    let failedText = ''

    for (let r = 0; r < REPEATS; r++) {
        const summary = await summarizeWithRetry({
        problemTitle: PROBLEM.title,
        problemDescription: PROBLEM.description,
        finalCode: s.code,
        events: s.events,
      })

      if (summary.startsWith('AI error') || summary.startsWith('Could not reach')) {
        console.log('Stopped:', summary)
        return
      }

      const problems = check(s, summary)
      totalRuns++
      if (problems.length === 0) {
        ok++
        passedRuns++
      } else {
        problems.forEach((p) => reasons.add(p))
        failedText = summary
      }
      await sleep(4000) // be gentle with the free API limits
    }

    console.log(`${ok === REPEATS ? 'PASS' : 'FAIL'}  ${s.name}  (${ok}/${REPEATS})`)
    reasons.forEach((p) => console.log('        - ' + p))
    if (SHOW && failedText) console.log('\n' + failedText + '\n')
  }

  const pct = Math.round((passedRuns / totalRuns) * 100)
  console.log('\n---------------------------')
  console.log(`Score: ${passedRuns} / ${totalRuns} summaries correct (${pct}%)`)
}

main()