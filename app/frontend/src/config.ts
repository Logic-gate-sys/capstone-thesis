export type View = 'overview' | 'models' | 'datasets' | 'experiments' | 'results' | 'docs'

export interface NavigationItem {
  id: View
  label: string
  icon: string
  count?: number
}

export interface Experiment {
  name: string
  model: string
  status: string
  metric: string
  tone: string
}

export interface Workspace {
  id: string
  name: string
}

export const appConfig = {
  title: 'ML Workbench',
  subtitle: 'Local model research',
  workspace: {
    label: 'WORKSPACE',
    name: 'Wound triage study',
  },
  workspaces: [
    { id: 'wound-triage', name: 'Wound triage study' },
    { id: 'comparative-study', name: 'Comparative study' },
  ] satisfies Workspace[],
  runtime: {
    status: 'Runtime status unavailable',
    engine: 'Python worker · local',
    capabilities: 'Baseline and model operations are under development',
  },
  navigation: [
    { id: 'overview', label: 'Overview', icon: '⌂' },
    { id: 'models', label: 'Models', icon: '◈' },
    { id: 'datasets', label: 'Datasets', icon: '▦' },
    { id: 'experiments', label: 'Experiments', icon: '⌁' },
    { id: 'results', label: 'Results', icon: '◌' },
  ] satisfies NavigationItem[],
} as const
