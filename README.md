# CodeRoom

A live coding-interview platform. An interviewer and a candidate share one room: the candidate's code appears live on the interviewer's screen, runs inside a locked Docker sandbox, is checked against public and hidden test cases, and the whole session is recorded so the interviewer can replay it and get an AI summary.

> 🎥 **Demo video:** _add link here_

![CodeRoom screenshot](screenshots/main.png)

## Features

- **Live rooms.** Two roles (interviewer, candidate) in one room over Socket.io. The interviewer watches in read-only mode and can switch problems for everyone.
- **Locked sandbox.** Every test runs in a fresh Docker container with no network, 128 MB memory, half a CPU, a read-only file system, no extra privileges, and a 5-second limit.
- **Public and hidden test cases.** Hidden tests never leave the server. The candidate only sees pass or fail for them.
- **Job queue.** Test runs go through a BullMQ and Redis queue with 4 workers, so a crowd of submissions waits in line instead of crashing the server.
- **Session replay.** Every code change, run, and problem switch is recorded. The interviewer drags a slider to watch the code evolve and jumps between key moments.
- **Integrity signals.** The replay marks large pastes from outside the editor, time spent away from the page, and long silent pauses. These are shown as signals, not proof, and the candidate sees a notice that they are recorded.
- **AI interview summary.** A short report that reads the recording (test results, pastes, time away) and suggests follow-up questions. It never gives a hire or reject verdict.
- **Two languages.** Python and JavaScript, each with its own Docker image and the same locks. The candidate picks the language, and the interviewer's screen follows.

![Replay screenshot](screenshots/replay.png)

## What I measured

| Test | Result |
|---|---|
| Load test(Python only): 50 submissions sent at the same moment (each with 4 tests, so 200 sandboxed runs) | 50 / 50 fully correct, 0 failed, 74.9 s total (4 workers, one laptop) |
| Sandbox checks: network access, writing files, memory bomb, infinite loop | All blocked or stopped (tested by hand) |
| AI summary accuracy: 8 scripted sessions with known facts, scored with keyword checks | 108 / 112 summaries correct (96%) over 4 runs; 40 / 40 on the latest |
"Sandbox checks in JavaScript: infinite loop stopped, network call blocked (tested by hand)."
| JavaScript sandbox checks: infinite loop, network call | Loop stopped after 5 s, network call blocked (tested by hand) |

**What these numbers don't show:**
- The load test ran on a single laptop with 4 workers. It shows the queue holds up under a burst, not what production scale looks like.
- The first load test failed at 36 / 50. Submissions waiting longer than 60 seconds were dropped, because I had set the queue wait limit too low. I found it in the logs and fixed it.
- The AI test uses 8 invented sessions and keyword checks. It tests whether the summary reports facts correctly and avoids made-up ones, not whether it is insightful. An early run missed some facts, and one summary was cut off mid-way.

## How it works

```
 Browser (React + Monaco)  <-- Socket.io -->  Node / Express server
        |                                          |
        |  Run / Submit                            |-- room state + session recording (in memory)
        +------------------------------------------>|
                                                   |-- BullMQ queue (Redis) --> 4 workers
                                                   |                              |
                                                   |                    one locked Docker container per test
                                                   |
                                                   +-- AI summary (Groq API)
```

## Tech stack

React, Vite, Monaco Editor, Node.js, Express, Socket.io, BullMQ, Redis, Docker, Groq API (`openai/gpt-oss-20b`)

## Run it locally

You need Node.js, Docker Desktop (running), and a free [Groq API key](https://console.groq.com).

```bash
# 1. Python image for the sandbox, and Redis for the queue
docker pull python:3.12-slim
docker run -d --name coderoom-redis -p 6379:6379 redis:7-alpine

# 2. Backend
cd backend
npm install
```

Create `backend/.env` with:

```
GROQ_API_KEY=your_key_here
```

```bash
node index.js

# 3. Frontend (in a second terminal)
cd frontend
npm install
npm run dev
```

Open two windows:

- Candidate: `http://localhost:5173/?room=test1&role=candidate`
- Interviewer: `http://localhost:5173/?room=test1&role=interviewer`

Optional scripts, run inside `backend`:

```bash
node loadtest.js 50     # fire 50 submissions at once
node evaluate.js 5      # score the AI summary (5 runs per scripted session)
```

## Known limitations

- Rooms and recordings live in server memory, so restarting the server erases them.
- There is no login. Anyone with a room link can join it.
- Python and JavaScript only, and one container per test case (a container per submission would be faster).
- The sandbox needs a host that allows Docker, so this is not deployed online.
- Integrity signals are hints for the interviewer to ask about, never evidence of cheating.

## Ideas for next

Store rooms and recordings in Redis, add login and room links that can't be guessed, run all of a submission's tests in one container, and support more languages.