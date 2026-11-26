import { ProjectMetadata, SupportedFramework } from './types';

/** Frameworks that build an app for a phone (they get the Devices tab). */
export const MOBILE_FRAMEWORKS: ReadonlySet<SupportedFramework> = new Set<SupportedFramework>(['react-native', 'ionic']);

export function isMobileProject(project: Pick<ProjectMetadata, 'framework'> | null | undefined): boolean {
  return !!project && MOBILE_FRAMEWORKS.has(project.framework);
}
