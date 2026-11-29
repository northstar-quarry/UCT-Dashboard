// Imported FIRST by main.jsx (before bootFetchStart), so every same-origin GET, /api/auth/me at boot included, rides out
// a web deploy quietly (lib/deployRetryFetch.js).
import { installDeployRetryFetch } from './deployRetryFetch'

installDeployRetryFetch()
