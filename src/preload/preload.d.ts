import { ProjectHubAPI } from './index';

declare global {
  interface Window {
    projectHubAPI: ProjectHubAPI;
  }
}

export {};
