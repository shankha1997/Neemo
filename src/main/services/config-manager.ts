import { ProjectMetadata, ProjectOverrideConfig } from '../../shared/types';
import { StorageService } from './storage-service';

export class ConfigManager {
  /**
   * Apply saved user configuration overrides to a list of scanned projects.
   */
  public static applyOverrides(projects: ProjectMetadata[]): ProjectMetadata[] {
    const settings = StorageService.getSettings();
    const overrides = settings.projectOverrides || {};

    return projects.map(proj => {
      const override = overrides[proj.id];
      if (!override) return proj;

      return {
        ...proj,
        customDisplayName: override.customDisplayName !== undefined ? override.customDisplayName : proj.customDisplayName,
        isFavorite: override.isFavorite !== undefined ? override.isFavorite : proj.isFavorite,
        preferredPort: override.preferredPort !== undefined ? override.preferredPort : proj.preferredPort,
        fallbackPorts: override.fallbackPorts !== undefined ? override.fallbackPorts : proj.fallbackPorts,
        customCommand: override.customCommand !== undefined ? override.customCommand : proj.customCommand,
        defaultScript: override.defaultScript !== undefined ? override.defaultScript : proj.defaultScript,
        deviceRunCommand: override.deviceRunCommand !== undefined ? override.deviceRunCommand : proj.deviceRunCommand,
        androidPackage: override.androidPackage !== undefined ? (override.androidPackage || undefined) : proj.androidPackage,
        mcpAllowedTools: override.mcpAllowedTools !== undefined ? override.mcpAllowedTools : proj.mcpAllowedTools,
        mcpAllowSensitiveData:
          override.mcpAllowSensitiveData !== undefined ? override.mcpAllowSensitiveData : proj.mcpAllowSensitiveData,
        env: override.env ? { ...(proj.env || {}), ...override.env } : proj.env
      };
    });
  }

  /**
   * Update configuration override for a project.
   */
  public static setProjectOverride(projectId: string, config: ProjectOverrideConfig): void {
    StorageService.saveProjectOverride(projectId, config);
  }
}
