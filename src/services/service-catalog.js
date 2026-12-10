import { serviceDefinitions } from "../config/services.js";
import Service from "../models/Service.js";

export async function ensureServiceCatalog() {
  await Promise.all(serviceDefinitions.map((definition) =>
    Service.updateOne(
      { serviceId: definition.serviceId },
      {
        $setOnInsert: {
          ...definition,
          priceKobo: null,
          enabled: false,
        },
      },
      { upsert: true },
    ),
  ));
}

export function serializeService(service) {
  return {
    id: service.serviceId,
    title: service.title,
    cat: service.category,
    feeKobo: service.priceKobo,
    enabled: service.enabled && Number.isSafeInteger(service.priceKobo),
  };
}
