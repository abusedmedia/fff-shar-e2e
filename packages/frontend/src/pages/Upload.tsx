import { type FormEvent, useState } from 'react'
import {
  Alert,
  Button,
  CopyButton,
  FileInput,
  Group,
  PasswordInput,
  SegmentedControl,
  Select,
  SimpleGrid,
  Stack,
  Text,
  TextInput,
  Textarea,
  Title,
} from '@mantine/core'
import {
  MAX_PAYLOAD_BYTES,
  MIN_PASSWORD_LENGTH,
  apiErrorMessage,
  apiUrl,
  encryptFile,
  generatePassphrase,
  resolveUploadUrl,
} from '../lib/crypto'

type Source = 'file' | 'text'

const EXPIRY_OPTIONS = [
  { value: '3600', label: '1 hour' },
  { value: '21600', label: '6 hours' },
  { value: '86400', label: '1 day' },
  { value: '259200', label: '3 days' },
  { value: '604800', label: '7 days (max)' },
]

export default function Upload() {
  const [source, setSource] = useState<Source>('file')
  const [file, setFile] = useState<File | null>(null)
  const [pastedText, setPastedText] = useState('')
  const [password, setPassword] = useState('')
  const [expiry, setExpiry] = useState<string | null>('604800')
  const [status, setStatus] = useState<string | null>(null)
  const [statusError, setStatusError] = useState(false)
  const [loading, setLoading] = useState(false)
  const [shareLink, setShareLink] = useState<string | null>(null)
  const [sharePassword, setSharePassword] = useState<string | null>(null)
  const [sharedKind, setSharedKind] = useState<Source | null>(null)

  function setUploadStatus(msg: string | null, isError = false) {
    setStatus(msg)
    setStatusError(isError)
  }

  function switchSource(value: string) {
    const next: Source = value === 'text' ? 'text' : 'file'
    setSource(next)
    if (next === 'file') setPastedText('')
    else setFile(null)
  }

  async function handleUpload(e: FormEvent) {
    e.preventDefault()
    if (loading) return

    const sharingText = source === 'text'
    if (sharingText) {
      if (pastedText.trim().length === 0) {
        setUploadStatus('Paste some text to share.', true)
        return
      }
    } else if (!file) {
      setUploadStatus('Choose a file to share.', true)
      return
    }

    if (!password || password.length < MIN_PASSWORD_LENGTH) {
      setUploadStatus(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`, true)
      return
    }

    const payloadFile = sharingText
      ? new File([pastedText], 'pasted-text.txt', {
          type: 'text/plain;charset=utf-8',
        })
      : file!

    if (payloadFile.size <= 0 || payloadFile.size > MAX_PAYLOAD_BYTES) {
      setUploadStatus('File is empty or exceeds the 95 MiB limit.', true)
      return
    }

    setLoading(true)
    setUploadStatus('Encrypting in your browser...')
    setShareLink(null)
    setSharePassword(null)
    setSharedKind(null)

    try {
      const { ciphertext, saltB64, ivB64, algo, kdf, iterations } = await encryptFile(
        payloadFile,
        password,
        sharingText ? 'text' : 'file',
      )
      if (ciphertext.byteLength > MAX_PAYLOAD_BYTES) {
        throw new Error('Encrypted payload exceeds the 95 MiB limit.')
      }
      setUploadStatus('Requesting upload slot...')

      const createResp = await fetch(apiUrl('/api/link'), {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({
          filename: sharingText ? 'pasted-text.txt' : 'file',
          sizeBytes: ciphertext.byteLength,
          expiresInSeconds: parseInt(expiry || '604800', 10),
          contentKind: sharingText ? 'text' : 'file',
          encryption: {
            salt: saltB64,
            iv: ivB64,
            algo,
            kdf,
            iterations,
          },
        }),
      })

      if (!createResp.ok) {
        throw new Error(await apiErrorMessage(createResp, 'Failed to create link'))
      }
      const payload = (await createResp.json()) as {
        slug: string
        uploadUrl: string
        uploadToken: string
      }

      const uploadUrl = resolveUploadUrl(payload.uploadUrl, payload.slug)

      setUploadStatus('Uploading encrypted data...')
      const uploadResp = await fetch(uploadUrl, {
        method: 'POST',
        headers: {
          'content-type': 'application/octet-stream',
          'x-share2e-upload-token': payload.uploadToken,
        },
        body: ciphertext,
      })

      if (!uploadResp.ok) {
        throw new Error(await apiErrorMessage(uploadResp, 'Upload failed'))
      }

      const origin = typeof window !== 'undefined' ? window.location.origin : ''
      const shareUrl = `${origin}/download?share=${encodeURIComponent(payload.slug)}`
      setShareLink(shareUrl)
      setSharePassword(password)
      setSharedKind(sharingText ? 'text' : 'file')
      setUploadStatus('Done. Share the link and the password.')
    } catch (err) {
      console.error(err)
      setUploadStatus(err instanceof Error ? err.message : 'Unexpected error', true)
    } finally {
      setLoading(false)
    }
  }

  return (
    <Stack gap="lg">
      <div>
        <Title order={1}>Share</Title>
        <Text c="dimmed">
          Encrypt a file or pasted text in your browser and get a short-lived link.
        </Text>
      </div>

      <form onSubmit={handleUpload}>
        <Stack gap="md">
          <SegmentedControl
            fullWidth
            size="md"
            value={source}
            onChange={switchSource}
            disabled={loading}
            data={[
              { label: 'Upload a file', value: 'file' },
              { label: 'Paste text', value: 'text' },
            ]}
            aria-label="What to share"
          />

          {source === 'file' ? (
            <FileInput
              label="File to share"
              placeholder="Choose a file"
              value={file}
              onChange={setFile}
              clearable
              disabled={loading}
              size="md"
            />
          ) : (
            <Textarea
              label="Text to share"
              placeholder="Paste or type the text you want to share"
              value={pastedText}
              onChange={(event) => setPastedText(event.currentTarget.value)}
              minRows={8}
              autosize
              maxRows={16}
              disabled={loading}
              size="md"
            />
          )}

          <PasswordInput
            label="Password"
            description="Used only in your browser. It is never sent to the server and cannot be recovered. Anyone with the link can try to guess a weak password offline."
            placeholder="Choose a strong password"
            minLength={MIN_PASSWORD_LENGTH}
            value={password}
            onChange={(event) => setPassword(event.currentTarget.value)}
            disabled={loading}
            size="md"
            autoComplete="new-password"
          />
          <Button
            type="button"
            variant="default"
            disabled={loading}
            onClick={() => setPassword(generatePassphrase())}
          >
            Generate password
          </Button>

          <Select
            label="Expiry"
            data={EXPIRY_OPTIONS}
            value={expiry}
            onChange={setExpiry}
            allowDeselect={false}
            disabled={loading}
            size="md"
          />

          <Button type="submit" size="lg" loading={loading}>
            Encrypt and share
          </Button>

          {status && (
            <Alert color={statusError ? 'red' : 'teal'} variant="light">
              {status}
            </Alert>
          )}
        </Stack>
      </form>

      {shareLink && sharePassword && (
        <Stack gap="sm">
          <Title order={2} size="h3">
            Share this securely
          </Title>
          <Text c="dimmed" size="sm">
            Send the link and the password via separate channels when possible.
          </Text>
          <TextInput label="Link" value={shareLink} readOnly />
          <PasswordInput label="Password" value={sharePassword} readOnly />
          <SimpleGrid cols={{ base: 1, xs: 2 }}>
            <CopyButton value={shareLink}>
              {({ copied, copy }) => (
                <Button variant="light" onClick={copy} fullWidth mih={44}>
                  {copied ? 'Link copied' : 'Copy link'}
                </Button>
              )}
            </CopyButton>
            <CopyButton value={sharePassword}>
              {({ copied, copy }) => (
                <Button variant="default" onClick={copy} fullWidth mih={44}>
                  {copied ? 'Password copied' : 'Copy password'}
                </Button>
              )}
            </CopyButton>
          </SimpleGrid>
          <Group gap="xs">
            <Text size="xs" c="dimmed">
              {sharedKind === 'text'
                ? 'Recipients will see the text after they enter the password.'
                : 'Recipients will download the file after they enter the password.'}
            </Text>
          </Group>
        </Stack>
      )}
    </Stack>
  )
}
