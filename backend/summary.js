require('dotenv').config({ quiet: true })

const MODEL = 'openai/gpt-oss-20b'
const PAUSE_SECONDS = 60

function clock(seconds) {
  const s = Math.max(0, Math.round(seconds))
  return `${Math.floor(s / 60)}:${String(s % 60).padStart(2, '0')}`
}

// Turns the recorded events into plain evidence lines for the AI
function buildEvidence(events) {
  if (events.length === 0) return null

  const start = events[0].t
  const timeline = []
  let runs = 0
  let pastes = 0
  let aways = 0
  let awaySeconds = 0
  let pauses = 0

  events.forEach((e, i) => {
    const at = clock((e.t - start) / 1000)

    if (i > 0) {
      const gap = (e.t - events[i - 1].t) / 1000
      const awayPart = e.type === 'signal' && e.kind === 'away' ? e.seconds : 0
      const idle = gap - awayPart
      if (idle >= PAUSE_SECONDS) {
        pauses++
        timeline.push(`${clock((events[i - 1].t - start) / 1000)} no activity for ${clock(idle)}`)
      }
    }

    if (e.type === 'run') {
      runs++
      timeline.push(`${at} ${e.role} clicked ${e.mode}: passed ${e.passed} of ${e.total} tests`)
    } else if (e.type === 'problem') {
      timeline.push(`${at} the problem was changed`)
    } else if (e.type === 'signal' && e.kind === 'paste') {
      pastes++
      timeline.push(`${at} pasted ${e.lines} line(s), ${e.chars} characters`)
    } else if (e.type === 'signal' && e.kind === 'away') {
      aways++
      awaySeconds += e.seconds
      timeline.push(`${at} came back after leaving the page for ${e.seconds} seconds`)
    }
  })

  const total = (events[events.length - 1].t - start) / 1000
  const lines = [`Session length: ${clock(total)}`]

  if (runs === 0) lines.push('Run/Submit clicks: 0 (the candidate never ran or submitted anything)')
  else lines.push(`Run/Submit clicks: ${runs}`)

  // Only list signals that actually happened, so the AI isn't tempted to mention zeros
  if (pastes > 0) lines.push(`Large pastes: ${pastes}`)
  if (aways > 0) lines.push(`Times the candidate left the page: ${aways} (${awaySeconds} seconds in total)`)
  if (pauses > 0) lines.push(`Pauses of ${PAUSE_SECONDS} seconds or more: ${pauses}`)

  lines.push('', 'Timeline:', ...(timeline.length ? timeline : ['(nothing besides typing)']))
  return lines.join('\n')
}

async function generateSummary({ problemTitle, problemDescription, finalCode, events }) {
  const evidence = buildEvidence(events)
  if (!evidence) return 'Nothing to summarize yet. Nothing has been recorded in this room.'

  const prompt = `You are helping a technical interviewer. Write a short report about this coding interview.

Problem: ${problemTitle} - ${problemDescription}

Candidate's final code:
${finalCode || '(empty)'}

Recording of the session:
${evidence}

Write these sections:
1. What the candidate did
2. Test results
3. Code quality (readability, correctness, edge cases)
4. Moments worth asking about (ONLY if the recording shows pastes, leaving the page, or pauses; otherwise leave this section out and do not mention them at all)
5. Questions the interviewer could ask next

Rules:
- Use only the information above. Never invent test results.
- Pastes, leaving the page and pauses are signals, not proof. Describe them neutrally. Never say the candidate cheated.
- Do NOT say whether to hire or reject the candidate.
- Keep it under 220 words.
- A paste is normal in programming. Mention it only as a neutral fact, never as a concern by itself.
- "Left the page" is not the same as a pause. A pause only appears in the timeline as "no activity". Never invent pauses, runs or results that are not in the recording.
- Say "ran" when the recording says Run, and "submitted" only when it says Submit.`

  try {
    const response = await fetch('https://api.groq.com/openai/v1/chat/completions', {
      method: 'POST',
      headers: {
        'Content-Type': 'application/json',
        Authorization: `Bearer ${process.env.GROQ_API_KEY}`,
      },
      body: JSON.stringify({
        model: MODEL,
        temperature: 0.2,
        max_completion_tokens: 3000,
        messages: [{ role: 'user', content: prompt }],
      }),
    })
    const data = await response.json()
    if (!response.ok) {
      console.log('Groq error:', data)
      return 'AI error: ' + (data.error?.message || 'unknown')
    }
    if (data.choices[0].finish_reason === 'length') {
      console.log('Warning: the summary was cut off (hit the length limit)')
    }
    return data.choices[0].message.content
  } catch (err) {
    console.log('Summary failed:', err)
    return 'Could not reach the AI service.'
  }
}

module.exports = { generateSummary }