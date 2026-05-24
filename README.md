# RiskScore Netlify Version

This version is designed for Netlify:
- Static frontend in `/public`
- Serverless analysis endpoint in `/netlify/functions/analyze.js`
- API route available as `/api/analyze` through `netlify.toml` redirect

## Required Netlify environment variables

Set these in Netlify Site settings → Environment variables:

```env
OPENAI_API_KEY=sk-...
OPENAI_MODEL=gpt-4.1-mini
```

## Local test

```bash
npm install
npx netlify dev
```

Open:

```text
http://localhost:8888
```

## Deploy

Recommended: push this folder to GitHub and import it into Netlify.

Build command:

```text
npm run build
```

Publish directory:

```text
public
```

Functions directory is configured in `netlify.toml`.
