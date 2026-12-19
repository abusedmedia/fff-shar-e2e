import { Anchor, Code, CopyButton, Button, List, Stack, Table, Text, Title } from '@mantine/core'
import { API_BASE_URL } from '../lib/crypto'

const SKILL_PATH = '/skills/share2e-e2e/SKILL.md'

function apiOrigin(): string {
  if (API_BASE_URL) return API_BASE_URL.replace(/\/$/, '')
  if (import.meta.env.DEV) return 'http://127.0.0.1:8791'
  if (typeof window !== 'undefined') return window.location.origin
  return 'https://YOUR_WORKER'
}

function Snippet({ value }: { value: string }) {
  return (
    <Stack gap="xs">
      <Code
        block
        style={{ overflowX: 'auto', whiteSpace: 'pre' }}
      >
        {value}
      </Code>
      <CopyButton value={value}>
        {({ copied, copy }) => (
          <Button variant="light" onClick={copy} mih={44} w="fit-content">
            {copied ? 'Copied' : 'Copy'}
          </Button>
        )}
      </CopyButton>
    </Stack>
  )
}

export default function Api() {
  const origin = apiOrigin()
  const skillUrl =
    typeof window !== 'undefined' ? `${window.location.origin}${SKILL_PATH}` : SKILL_PATH

  const encryptExample = `// Node 20+ or any runtime with Web Crypto
const password = process.env.SHARE2E_PASSWORD
const filename = 'message.txt'
const payload = new TextEncoder().encode('hello from agent A')
const nameBytes = new TextEncoder().encode(filename)
const envelope = new Uint8Array(8 + 1 + 2 + nameBytes.length + payload.length)
envelope.set(new TextEncoder().encode('SHR2E001'), 0)
envelope[8] = 1 // text
envelope[9] = (nameBytes.length >> 8) & 0xff
envelope[10] = nameBytes.length & 0xff
envelope.set(nameBytes, 11)
envelope.set(payload, 11 + nameBytes.length)

const salt = crypto.getRandomValues(new Uint8Array(16))
const iv = crypto.getRandomValues(new Uint8Array(12))
const keyMaterial = await crypto.subtle.importKey(
  'raw',
  new TextEncoder().encode(password),
  { name: 'PBKDF2' },
  false,
  ['deriveKey'],
)
const key = await crypto.subtle.deriveKey(
  { name: 'PBKDF2', salt, iterations: 600000, hash: 'SHA-256' },
  keyMaterial,
  { name: 'AES-GCM', length: 256 },
  false,
  ['encrypt'],
)
const ciphertext = new Uint8Array(
  await crypto.subtle.encrypt({ name: 'AES-GCM', iv }, key, envelope),
)
const b64 = (u8) => Buffer.from(u8).toString('base64')`

  const createExample = `curl -sS -X POST '${origin}/api/link' \\
  -H 'content-type: application/json' \\
  -d '{
    "filename": "file",
    "sizeBytes": '"$CIPHERTEXT_BYTES"',
    "expiresInSeconds": 3600,
    "contentKind": "text",
    "encryption": {
      "salt": "'"$SALT_B64"'",
      "iv": "'"$IV_B64"'",
      "algo": "AES-GCM-256",
      "kdf": "PBKDF2-SHA-256",
      "iterations": 600000
    }
  }'`

  const uploadExample = `curl -sS -X POST '${origin}/api/upload/SLUG' \\
  -H 'content-type: application/octet-stream' \\
  -H 'x-share2e-upload-token: UPLOAD_TOKEN' \\
  --data-binary @ciphertext.bin`

  const downloadExample = `curl -sS -D headers.txt '${origin}/api/download/SLUG' \\
  -o ciphertext.bin
# Read x-share2e-encryption-meta from headers.txt`

  const decryptExample = `const meta = JSON.parse(encryptionMetaHeader)
const salt = Uint8Array.from(atob(meta.salt), (c) => c.charCodeAt(0))
const iv = Uint8Array.from(atob(meta.iv), (c) => c.charCodeAt(0))
const keyMaterial = await crypto.subtle.importKey(
  'raw',
  new TextEncoder().encode(password),
  { name: 'PBKDF2' },
  false,
  ['deriveKey'],
)
const key = await crypto.subtle.deriveKey(
  { name: 'PBKDF2', salt, iterations: meta.iterations, hash: 'SHA-256' },
  keyMaterial,
  { name: 'AES-GCM', length: 256 },
  false,
  ['decrypt'],
)
const plaintext = new Uint8Array(
  await crypto.subtle.decrypt({ name: 'AES-GCM', iv }, key, ciphertext),
)
// plaintext is a SHR2E001 envelope: filename and payload are inside`

  return (
    <Stack gap="lg">
      <div>
        <Title order={1}>API</Title>
        <Text c="dimmed">
          Use SHARE2E as a pure HTTP API. Encrypt on the client, upload ciphertext, and
          decrypt with the shared password.
        </Text>
      </div>

      <Text>
        The Worker stores ciphertext plus non-secret metadata such as size, expiry, and
        encryption hints. The password never goes in a request. Agree on the password out
        of band, then exchange a slug. Keep the upload token private; it is only for the
        sender.
      </Text>

      <Stack gap="sm">
        <Title order={2} size="h3">
          Base URL
        </Title>
        <Text>
          Point clients at the Worker origin. Local development uses{' '}
          <Code>http://127.0.0.1:8791</Code>. This page currently uses{' '}
          <Code>{origin}</Code>.
        </Text>
        <Text size="sm" c="dimmed">
          Browser CORS is limited to configured frontend origins. Responses expose{' '}
          <Code>content-disposition</Code>, <Code>x-share2e-encryption-meta</Code>, and{' '}
          <Code>x-share2e-content-kind</Code>.
        </Text>
      </Stack>

      <Stack gap="sm">
        <Title order={2} size="h3">
          Encryption contract
        </Title>
        <List spacing="xs">
          <List.Item>
            Derive an AES-GCM-256 key with PBKDF2-SHA-256, 600000 iterations, and a
            16-byte random salt.
          </List.Item>
          <List.Item>Encrypt with a 12-byte random IV. AES-GCM appends a 16-byte tag.</List.Item>
          <List.Item>
            Wrap filename and payload in a <Code>SHR2E001</Code> envelope before encryption
            so the original filename stays off the server.
          </List.Item>
          <List.Item>
            Send salt and IV as standard Base64. Set <Code>algo</Code> to{' '}
            <Code>AES-GCM-256</Code> and <Code>kdf</Code> to <Code>PBKDF2-SHA-256</Code>.
          </List.Item>
          <List.Item>
            <Code>sizeBytes</Code> is the ciphertext length, including the GCM tag.
          </List.Item>
          <List.Item>
            Use a password of at least 12 characters. Short passwords can be guessed offline
            by anyone who has the slug.
          </List.Item>
        </List>
      </Stack>

      <Stack gap="sm">
        <Title order={2} size="h3">
          Endpoints
        </Title>
        <Table.ScrollContainer minWidth={480}>
          <Table striped highlightOnHover withTableBorder>
            <Table.Thead>
              <Table.Tr>
                <Table.Th>Method</Table.Th>
                <Table.Th>Path</Table.Th>
                <Table.Th>Purpose</Table.Th>
              </Table.Tr>
            </Table.Thead>
            <Table.Tbody>
              <Table.Tr>
                <Table.Td>
                  <Code>GET</Code>
                </Table.Td>
                <Table.Td>
                  <Code>/</Code>
                </Table.Td>
                <Table.Td>
                  Health JSON <Code>{`{ ok, service: "share2e" }`}</Code>
                </Table.Td>
              </Table.Tr>
              <Table.Tr>
                <Table.Td>
                  <Code>POST</Code>
                </Table.Td>
                <Table.Td>
                  <Code>/api/link</Code>
                </Table.Td>
                <Table.Td>Reserve a slug, return a one-time upload token</Table.Td>
              </Table.Tr>
              <Table.Tr>
                <Table.Td>
                  <Code>POST</Code>
                </Table.Td>
                <Table.Td>
                  <Code>/api/upload/:slug</Code>
                </Table.Td>
                <Table.Td>Upload ciphertext once with the upload token</Table.Td>
              </Table.Tr>
              <Table.Tr>
                <Table.Td>
                  <Code>GET</Code>
                </Table.Td>
                <Table.Td>
                  <Code>/api/download/:slug</Code>
                </Table.Td>
                <Table.Td>Stream ciphertext plus encryption headers</Table.Td>
              </Table.Tr>
            </Table.Tbody>
          </Table>
        </Table.ScrollContainer>
        <Text size="sm" c="dimmed">
          Default max payload is 95 MiB. Default expiry is 7 days;{' '}
          <Code>expiresInSeconds</Code> is capped at that default. Errors are JSON{' '}
          <Code>{`{ "error": "..." }`}</Code>. Create, upload, and download are rate limited.
        </Text>
      </Stack>

      <Stack gap="sm">
        <Title order={2} size="h3">
          1. Encrypt locally
        </Title>
        <Snippet value={encryptExample} />
      </Stack>

      <Stack gap="sm">
        <Title order={2} size="h3">
          2. Create a link
        </Title>
        <Text>
          <Code>POST /api/link</Code> returns <Code>slug</Code>, relative{' '}
          <Code>uploadUrl</Code>, <Code>uploadToken</Code>, and <Code>expiresAt</Code>.
          Prefix <Code>uploadUrl</Code> with the Worker origin before uploading. Do not
          share the upload token.
        </Text>
        <Snippet value={createExample} />
      </Stack>

      <Stack gap="sm">
        <Title order={2} size="h3">
          3. Upload ciphertext
        </Title>
        <Snippet value={uploadExample} />
        <Text size="sm" c="dimmed">
          Share the slug and the password on separate channels when you can. A browser
          recipient can also open <Code>/download?share=SLUG</Code>.
        </Text>
      </Stack>

      <Stack gap="sm">
        <Title order={2} size="h3">
          4. Download and decrypt
        </Title>
        <Snippet value={downloadExample} />
        <Snippet value={decryptExample} />
      </Stack>

      <Stack gap="sm">
        <Title order={2} size="h3">
          Agent skill
        </Title>
        <Text>
          Agents can load the SHARE2E skill and exchange end-to-end encrypted payloads
          with a shared password:
        </Text>
        <Anchor href={SKILL_PATH} target="_blank" rel="noopener noreferrer">
          {skillUrl}
        </Anchor>
      </Stack>
    </Stack>
  )
}
