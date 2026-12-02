# utils
Node utils package for my project

## Cache encryption

`CacheManager` stores its caches in `<cwd>/<CACHE_FOLDER>/.utilscache`. Set `CACHE_ENCRYPTION_KEY` to encrypt them at
rest (AES-256-GCM):

```bash
openssl rand -base64 32
```

- Without the variable, caches are plain JSON.
- Existing plain caches are encrypted the first time they are read or written with a key.
- If the key is missing, invalid or wrong, encrypted caches can't be read, and they are never overwritten.
- **Losing the key means losing the caches.** Keep a copy outside of the host, and never commit it.
