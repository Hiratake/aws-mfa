import type { GlobalConfig } from 'semantic-release'

// https://semantic-release.org/usage/configuration
const Configuration: GlobalConfig = {
  branches: ['main'],
  plugins: [
    '@semantic-release/commit-analyzer',
    '@semantic-release/release-notes-generator',
    '@semantic-release/changelog',
    '@semantic-release/npm',
    [
      '@semantic-release/git',
      {
        message: 'chore(release): ${nextRelease.version} [skip ci]',
      },
    ],
    '@semantic-release/github',
  ],
  repositoryUrl: 'https://github.com/Hiratake/aws-mfa.git',
  tagFormat: 'v${version}',
}

export default Configuration
