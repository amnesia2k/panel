import { z } from "zod";

export const dockerPortSchema = z.object({
  private: z.number(),
  public: z.number().optional(),
  ip: z.string().optional(),
  type: z.string(),
});
export type DockerPort = z.infer<typeof dockerPortSchema>;

export const dockerContainerSchema = z.object({
  id: z.string(),
  name: z.string(),
  image: z.string(),
  state: z.string(),
  status: z.string(),
  created: z.number(),
  ports: z.array(dockerPortSchema),
  project: z.string().optional(),
  service: z.string().optional(),
  workingDir: z.string().optional(),
});
export type DockerContainer = z.infer<typeof dockerContainerSchema>;

export const dockerImageSchema = z.object({
  id: z.string(),
  tags: z.array(z.string()),
  size: z.number(),
  created: z.number(),
  containers: z.number(),
});
export type DockerImage = z.infer<typeof dockerImageSchema>;

export const dockerVolumeSchema = z.object({
  name: z.string(),
  driver: z.string(),
  mountpoint: z.string(),
  project: z.string().optional(),
});
export type DockerVolume = z.infer<typeof dockerVolumeSchema>;

export const dockerNetworkSchema = z.object({
  id: z.string(),
  name: z.string(),
  driver: z.string(),
  scope: z.string(),
  project: z.string().optional(),
});
export type DockerNetwork = z.infer<typeof dockerNetworkSchema>;

export const dockerOverviewSchema = z.object({
  available: z.boolean(),
  installed: z.boolean().optional(),
  version: z.string().optional(),
  message: z.string().optional(),
  containers: z.array(dockerContainerSchema),
  images: z.array(dockerImageSchema),
  volumes: z.array(dockerVolumeSchema),
  networks: z.array(dockerNetworkSchema),
});
export type DockerOverview = z.infer<typeof dockerOverviewSchema>;

export const dockerStatSchema = z.object({
  id: z.string(),
  cpuTotal: z.number(),
  systemTotal: z.number(),
  onlineCpus: z.number(),
  memoryUsed: z.number(),
  memoryLimit: z.number(),
});
export type DockerStat = z.infer<typeof dockerStatSchema>;

export const dockerStatsSchema = z.object({ stats: z.array(dockerStatSchema) });
export const dockerLogsSchema = z.object({ text: z.string() });

export const CONTAINER_ACTIONS = ["start", "stop", "restart", "remove"] as const;
export type ContainerAction = (typeof CONTAINER_ACTIONS)[number];
