const N = Number(process.argv[2] || 20) // how many submissions at once

const goodCode = 'a, b = map(int, input().split())\nprint(a + b)'

async function oneSubmission(i) {
  const start = Date.now()
  try {
    const res = await fetch('http://localhost:3001/judge', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ code: goodCode, mode: 'submit' }),
    })
    const data = await res.json()
    const allPassed = data.results && data.results.every((r) => r.passed)
    return { ok: allPassed, ms: Date.now() - start }
  } catch (err) {
    return { ok: false, ms: Date.now() - start }
  }
}

async function main() {
  console.log(`Sending ${N} submissions at the same time...`)
  const start = Date.now()
  const all = await Promise.all(Array.from({ length: N }, (_, i) => oneSubmission(i)))
  const seconds = ((Date.now() - start) / 1000).toFixed(1)

  const passed = all.filter((r) => r.ok).length
  const times = all.map((r) => r.ms).sort((a, b) => a - b)
  const p95 = times[Math.floor(times.length * 0.95) - 1] || times[times.length - 1]

  console.log('---------------------------')
  console.log(`Submissions sent:      ${N}`)
  console.log(`Fully correct:         ${passed} / ${N}`)
  console.log(`Total time:            ${seconds} s`)
  console.log(`Slowest (p95) result:  ${(p95 / 1000).toFixed(1)} s`)
}

main()