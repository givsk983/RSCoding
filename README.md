# RSCoding · 渐识渐行

**English** | [简体中文](README.zh-CN.md) | [한국어](README.ko.md)

Toward a recursively self-improving coding platform. Claude, GPT and Gemini discuss your idea together, the discussion turns into to-dos, and an AI writes the code. Nothing reaches your project until you accept it.

It is a Mac app that runs on your own computer and uses the AI subscriptions you already have.

> The interface is in Chinese only for now. Button names are given below in Chinese with a translation.

## What it can do today

### Discuss with several AIs

- Seat up to 4 AIs around one project. They speak in turn, see what the others said, and answer or disagree. You can join in at any time.
- After each round, a model you choose sums up what everyone agrees on, where they differ, and what is waiting for your decision.
- New ideas are added to a mind map and a to-do list. When the discussion changes an existing item, it is reworded, moved or merged, and you can undo that.
- The AIs can work from an overview of your project folder, so they know what already exists.
- Only you decide what gets built.

### Let an AI build it

- Pick a to-do, click **让 AI 做** (Let AI do it), and choose Claude, GPT or Gemini.
- The AI works in a copy of your project. Your own files stay as they are until you click **采用** (Accept).
- Up to 3 tasks can run at the same time. If your project has changed in the meantime, the changes are merged. If they conflict, nothing is changed and you are told which files are affected.
- The AI stops to ask when only you can decide. You can also interrupt it, ask for changes, or hand the task to a different AI.
- It can run the project's own Node.js tests, and open the web page it made to check it.
- Problems it runs into are reported back to the discussion.

### Workbench

- Each task has its own page, with the conversation on the left and a live preview or the list of changes on the right.
- You can send screenshots to Claude and GPT while they work.
- Every accept, undo and restore saves a version, so you can go back.

### Isolation

- AI-written code runs inside a macOS sandbox. It can only change its own copy, and it cannot read your other personal files or chat history.
- Claude works with Claude Code's own tools and protections. Going online is checked by its automatic review first, and anything outside the copy stops and asks you. The review is done by an AI too and can be wrong. You can switch back to the stricter setup in Settings.
- GPT works with Codex's own tools, and Gemini with a small set of tools from this app. Both run inside the app's sandbox. They can search, open public websites and install npm dependencies by themselves. They cannot reach other programs on your Mac or devices on your local network.
- GPT and Gemini have no automatic review, so they could carry project content online. You can turn network access off for each of them in Settings. With it off, you are asked before dependencies are installed unless you allowed it for that task.
- A per-project switch, **放开干活** (Work freely), also lets GPT and Gemini use the developer tools installed on your Mac. It is off by default, and the risks are explained before you turn it on.

### One-to-one chat

- Chat with 12 models from the three companies and choose how hard they think. They can search the web when needed. Claude and GPT also accept images.
- **关于我** (About me) can collect clues about you from what you say, each with the original quote. It stays off until you choose a model for it, and the clues are not sent to the chat models.

## What you need

- A Mac. It has been tried on macOS 27 with Apple silicon.
- [Node.js](https://nodejs.org) 24 or later, and git. If git is missing, run `xcode-select --install`.
- At least one of these:

| AI | How it connects |
|---|---|
| Claude | [Claude Code](https://code.claude.com/docs), installed and signed in with your Claude subscription |
| GPT | Sign in with ChatGPT in the app's settings (Plus or Pro). To let GPT build things, also install the ChatGPT app for Mac |
| Gemini | Google's [Antigravity](https://antigravity.google) command-line tool, signed in with your Google account. The free plan works |

Project overviews are written by Claude Haiku, so that feature needs Claude Code.

## Getting started

```bash
git clone https://github.com/givsk983/RSCoding.git
cd RSCoding
npm install
npm run build
```

This puts **渐识渐行** in your Applications folder. Open it from there.

To try it in a browser without building the app, run `npm start`. In this mode the AI cannot check web pages by itself, and there are no system notifications.

## Your data

- Chats, projects and clues are stored on your Mac, in `~/Library/Application Support/jianshi/data/`. The chat database is backed up once a day, and the last 7 backups are kept.
- What you send to an AI goes to the company behind it: Anthropic, OpenAI or Google. When an AI builds something, the project files it reads go to that company too.
- Files ignored by `.gitignore` and common key files such as `.env` are not copied for the AI.

## Not there yet

- Mac only, and Chinese interface only.
- The workbench, network access for GPT and Gemini, and **放开干活** (Work freely) are new. So far they have only been tested with stand-in AIs, not real accounts.
- Installing dependencies and previewing work for web pages and Node.js projects that use npm.
- Android apps cannot be packaged yet.
- It can already change its own source code, but you still have to rebuild and reinstall the app yourself afterwards.

## Tests

```bash
npm test
```

The tests use stand-in AIs, so they do not use up your subscriptions.

---

This is a personal project. It is not affiliated with Anthropic, OpenAI or Google.
