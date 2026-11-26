import { SupportedFramework, AppSettings } from './types';

export const DEFAULT_SETTINGS: AppSettings = {
  rootDirectories: [],
  activeRootDirectory: '',
  theme: 'dark',
  autoScanOnStartup: true,
  maxScanDepth: 4,
  portRangeStart: 3000,
  portRangeEnd: 9999,
  defaultForwardMode: 'localhost',
  openBrowserOnStart: true,
  projectOverrides: {},
  windowBounds: {
    width: 1360,
    height: 860,
  },
};

export const DEFAULT_FRAMEWORK_PORTS: Record<SupportedFramework, number> = {
  angular: 4200,
  react: 3000,
  nextjs: 3000,
  vue: 5173,
  vite: 5173,
  ionic: 8100,
  'react-native': 8081,
  nodejs: 3000,
  express: 3000,
  nestjs: 3000,
  dotnet: 5000,
  'python-django': 8000,
  'python-flask': 5000,
  'python-fastapi': 8000,
  'java-spring': 8080,
  unknown: 3000,
};

export const DEFAULT_FALLBACK_SEQUENCE: number[] = [100, 200, 300, 1000, 1100, 1200];

export const FRAMEWORK_DISPLAY_NAMES: Record<SupportedFramework, string> = {
  angular: 'Angular',
  react: 'React',
  nextjs: 'Next.js',
  vue: 'Vue.js',
  vite: 'Vite',
  ionic: 'Ionic',
  'react-native': 'React Native',
  nodejs: 'Node.js',
  express: 'Express',
  nestjs: 'NestJS',
  dotnet: '.NET Core / ASP.NET',
  'python-django': 'Django',
  'python-flask': 'Flask',
  'python-fastapi': 'FastAPI',
  'java-spring': 'Spring Boot',
  unknown: 'Custom Project',
};

export const IGNORED_DIRECTORY_NAMES = new Set([
  'node_modules',
  '.git',
  '.svn',
  '.hg',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.output',
  'coverage',
  'bin',
  'obj',
  'target',
  '__pycache__',
  '.venv',
  'venv',
  'env',
  '.idea',
  '.vscode',
  'tools',
  'fonts',
  'lib',
]);
