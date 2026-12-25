import { z } from "zod";

export const serviceUnitSchema = z.object({
  name: z.string(),
  description: z.string(),
  load: z.string(),
  active: z.string(),
  sub: z.string(),
  enabled: z.string(),
  guard: z.enum(["none", "confirm", "locked"]),
});
export type ServiceUnit = z.infer<typeof serviceUnitSchema>;

export const servicesListSchema = z.object({ units: z.array(serviceUnitSchema) });

export const serviceDetailSchema = z.object({
  unit: serviceUnitSchema,
  mainPid: z.number().optional(),
  memoryBytes: z.number().optional(),
  since: z.string().optional(),
  fragmentPath: z.string().optional(),
  journal: z.string(),
});
export type ServiceDetail = z.infer<typeof serviceDetailSchema>;

export const serviceControlSchema = z.object({ unit: serviceUnitSchema });

export const SERVICE_ACTIONS = ["start", "stop", "restart", "reload", "enable", "disable"] as const;
export type ServiceAction = (typeof SERVICE_ACTIONS)[number];
