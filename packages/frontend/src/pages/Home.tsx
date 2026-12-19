import { Anchor, Badge, Button, Group, Stack, Text, Title } from '@mantine/core'
import { Link } from 'react-router-dom'
import { REPO_URL } from '../site.ts'

const SKILL_PATH = '/skills/share2e-e2e/SKILL.md'

export default function Home() {
  const skillUrl =
    typeof window !== 'undefined' ? `${window.location.origin}${SKILL_PATH}` : SKILL_PATH
  return (
    <Stack gap="lg">
      <Group justify="space-between" align="flex-start" wrap="nowrap">
        <div>
          <Title order={1}>SHARE2E</Title>
          <Text c="dimmed">Private, browser-encrypted sharing</Text>
        </div>
        <Badge
          component="a"
          href={REPO_URL}
          variant="light"
          color="teal"
          size="lg"
          target="_blank"
          rel="noopener noreferrer"
          style={{ cursor: 'pointer' }}
        >
          v1 · OSS
        </Badge>
      </Group>

      <Text>
        Encrypt a file or pasted text in your browser, then share a short-lived link.
        The password never leaves your browser. The server stores ciphertext and non-secret
        link metadata such as size and expiry.
      </Text>

      <Stack gap="sm">
        <Button component={Link} to="/upload" size="lg">
          Share a file or text
        </Button>
        <Button component={Link} to="/download" size="lg" variant="default">
          Open a share link
        </Button>
        <Button component={Link} to="/api" size="lg" variant="subtle">
          Use the HTTP API
        </Button>
      </Stack>

      <Text size="sm">
        Agents can load the end-to-end exchange skill at{' '}
        <Anchor href={SKILL_PATH} size="sm" target="_blank" rel="noopener noreferrer">
          {skillUrl}
        </Anchor>
        .
      </Text>

      <Text size="sm" c="dimmed">
        This is a reference implementation. Review the{' '}
        <Anchor href={REPO_URL} size="sm" target="_blank" rel="noopener noreferrer">
          source on GitHub
        </Anchor>{' '}
        and security model before relying on it for sensitive data.
      </Text>
    </Stack>
  )
}
