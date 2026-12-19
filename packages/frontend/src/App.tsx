import { Anchor, AppShell, Burger, Container, Group, NavLink, Stack, Text } from '@mantine/core'
import { useDisclosure } from '@mantine/hooks'
import { Link, Outlet, useLocation } from 'react-router-dom'
import { REPO_URL } from './site.ts'

const NAV = [
  { to: '/', label: 'Home', end: true },
  { to: '/upload', label: 'Share', end: false },
  { to: '/download', label: 'Open', end: false },
  { to: '/api', label: 'API', end: false },
] as const

export default function App() {
  const location = useLocation()
  const [opened, { toggle, close }] = useDisclosure()

  return (
    <AppShell
      header={{ height: 60 }}
      navbar={{
        width: 240,
        breakpoint: 'sm',
        collapsed: { mobile: !opened },
      }}
      padding="md"
    >
      <AppShell.Header>
        <Group h="100%" px="md" justify="space-between">
          <Group gap="sm">
            <Burger
              opened={opened}
              onClick={toggle}
              hiddenFrom="sm"
              size={44}
              aria-label={opened ? 'Close navigation' : 'Open navigation'}
            />
            <Text
              component={Link}
              to="/"
              fw={700}
              size="lg"
              c="inherit"
              td="none"
              onClick={close}
            >
              SHARE2E
            </Text>
          </Group>
        </Group>
      </AppShell.Header>

      <AppShell.Navbar p="md">
        <Stack gap="md" style={{ height: '100%' }}>
          <Stack gap={0} style={{ flex: 1 }}>
            {NAV.map((item) => {
              const active = item.end
                ? location.pathname === item.to
                : location.pathname === item.to || location.pathname.startsWith(`${item.to}/`)
              return (
                <NavLink
                  key={item.to}
                  component={Link}
                  to={item.to}
                  label={item.label}
                  active={active}
                  mih={44}
                  onClick={close}
                />
              )
            })}
          </Stack>
          <Anchor href={REPO_URL} size="sm" target="_blank" rel="noopener noreferrer" mih={44}>
            Source on GitHub
          </Anchor>
        </Stack>
      </AppShell.Navbar>

      <AppShell.Main>
        <Container
          size={location.pathname === '/api' ? 'md' : 'sm'}
          px={0}
          py={{ base: 'xs', sm: 'md' }}
        >
          <Outlet />
        </Container>
      </AppShell.Main>
    </AppShell>
  )
}
