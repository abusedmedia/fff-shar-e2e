import { type FormEvent, useState } from 'react'
import { useNavigate, useSearchParams } from 'react-router-dom'
import {
  Alert,
  Button,
  CopyButton,
  PasswordInput,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Textarea,
  Title,
  Code,
} from '@mantine/core'
import {
  apiErrorMessage,
  apiUrl,
  decryptBytes,
  parseContentDispositionFilename,
  unwrapEnvelope,
} from '../lib/crypto'

function describeError(err: unknown): string {
  if (err instanceof DOMException && err.name === 'OperationError') {
    return 'Could not decrypt. Check the password and try again.'
  }
  if (err instanceof Error) return err.message
  return 'Unexpected error'
}

function downloadBlob(bytes: Uint8Array, filename: string) {
  const blob = new Blob([bytes as BlobPart])
  const url = URL.createObjectURL(blob)
  const anchor = document.createElement('a')
  anchor.href = url
  anchor.download = filename
  document.body.appendChild(anchor)
  anchor.click()
  anchor.remove()
  URL.revokeObjectURL(url)
}

export default function Download() {
  const [searchParams] = useSearchParams()
  const navigate = useNavigate()
  const slug = searchParams.get('share')

  const [code, setCode] = useState('')
  const [password, setPassword] = useState('')
  const [status, setStatus] = useState<string | null>(null)
  const [statusError, setStatusError] = useState(false)
  const [loading, setLoading] = useState(false)
  const [plainText, setPlainText] = useState<string | null>(null)

  function setDlStatus(msg: string | null, isError = false) {
    setStatus(msg)
    setStatusError(isError)
  }

  function openCode(e: FormEvent) {
    e.preventDefault()
    const trimmed = code.trim()
    if (!trimmed) {
      setDlStatus('Enter the share code from the link.', true)
      return
    }
    setDlStatus(null)
    navigate(`/download?share=${encodeURIComponent(trimmed)}`)
  }

  async function handleDownload() {
    if (loading) return
    if (!slug) {
      setDlStatus('No share code in the URL. Use the link you received.', true)
      return
    }
    if (!password) {
      setDlStatus('Password required.', true)
      return
    }

    setLoading(true)
    setPlainText(null)
    setDlStatus('Fetching encrypted data...')

    try {
      const resp = await fetch(apiUrl(`/api/download/${encodeURIComponent(slug)}`))
      if (!resp.ok) {
        throw new Error(
          await apiErrorMessage(resp, `Download failed with ${resp.status}`),
        )
      }

      const encryptionHeader = resp.headers.get('x-share2e-encryption-meta')
      if (!encryptionHeader) {
        throw new Error('Missing encryption metadata')
      }
      const encryptionMeta = JSON.parse(encryptionHeader) as {
        salt: string
        iv: string
        iterations?: number
      }

      const blob = await resp.arrayBuffer()
      setDlStatus('Decrypting in your browser...')

      const plaintextBytes = await decryptBytes(
        new Uint8Array(blob),
        password,
        encryptionMeta,
      )

      const envelope = unwrapEnvelope(plaintextBytes)
      const filenameHeader = resp.headers.get('content-disposition') || ''
      const filename = envelope
        ? envelope.filename
        : parseContentDispositionFilename(filenameHeader)
      const contentKind = envelope
        ? envelope.contentKind
        : resp.headers.get('x-share2e-content-kind')
      const payload = envelope ? envelope.payload : plaintextBytes

      if (contentKind === 'text') {
        setPlainText(new TextDecoder().decode(payload))
        setDlStatus('Text decrypted.')
      } else {
        downloadBlob(payload, filename)
        setDlStatus('File decrypted and downloaded.')
      }
    } catch (err) {
      console.error(err)
      setDlStatus(describeError(err), true)
    } finally {
      setLoading(false)
    }
  }

  if (!slug) {
    return (
      <Stack gap="lg">
        <div>
          <Title order={1}>Open</Title>
          <Text c="dimmed">
            Open the share link you received, or enter the share code.
          </Text>
        </div>
        <form onSubmit={openCode}>
          <Stack gap="md">
            <TextInput
              label="Share code"
              placeholder="Paste the code from the link"
              value={code}
              onChange={(event) => setCode(event.currentTarget.value)}
              size="md"
            />
            <Button type="submit" size="lg">
              Continue
            </Button>
            {status && (
              <Alert color={statusError ? 'red' : 'teal'} variant="light">
                {status}
              </Alert>
            )}
          </Stack>
        </form>
        <Text size="sm" c="dimmed">
          A share link looks like <Code>/download?share=xxxxx</Code>
        </Text>
      </Stack>
    )
  }

  return (
    <Stack gap="lg">
      <div>
        <Title order={1}>Open</Title>
        <Text c="dimmed">
          Share code: <Code>{slug}</Code>
        </Text>
      </div>

      <Stack gap="md">
        <PasswordInput
          label="Password"
          placeholder="Enter the password shared with you"
          value={password}
          onChange={(event) => setPassword(event.currentTarget.value)}
          disabled={loading}
          size="md"
          autoComplete="current-password"
        />
        <Button size="lg" onClick={handleDownload} loading={loading}>
          Decrypt
        </Button>
        {status && (
          <Alert color={statusError ? 'red' : 'teal'} variant="light">
            {status}
          </Alert>
        )}
      </Stack>

      {plainText !== null && (
        <Stack gap="sm">
          <Textarea
            label="Shared text"
            value={plainText}
            readOnly
            autosize
            minRows={6}
            maxRows={18}
          />
          <SimpleGrid cols={{ base: 1, xs: 2 }}>
            <CopyButton value={plainText}>
              {({ copied, copy }) => (
                <Button variant="light" onClick={copy} fullWidth mih={44}>
                  {copied ? 'Copied' : 'Copy text'}
                </Button>
              )}
            </CopyButton>
            <Button
              variant="default"
              fullWidth
              mih={44}
              onClick={() =>
                downloadBlob(new TextEncoder().encode(plainText), 'pasted-text.txt')
              }
            >
              Download .txt
            </Button>
          </SimpleGrid>
        </Stack>
      )}
    </Stack>
  )
}
