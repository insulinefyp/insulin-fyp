import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query';
import { api } from '../services/api';

export const DELIVERY_STATUS_KEY = ['delivery', 'status'];
export const DELIVERY_HISTORY_KEY = ['delivery', 'history'];

// Five seconds when idle, one while the motor runs. The progress bar needs
// frequent updates; nothing else does.
export function useDeliveryStatus() {
  return useQuery({
    queryKey: DELIVERY_STATUS_KEY,
    queryFn: () => api.getDeliveryStatus(),
    refetchInterval: (query) =>
      query.state.data?.device?.state === 'running' ? 1000 : 5000,
  });
}

export function useDeliveryHistory(limit = 20) {
  return useQuery({
    queryKey: [...DELIVERY_HISTORY_KEY, limit],
    queryFn: () => api.getDeliveryHistory(limit),
  });
}

export function useRequestDelivery() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: (payload) => api.requestDelivery(payload),
    onSuccess: () => {
      // The record lands as pending; the backend reconciles it from its own
      // poll a few seconds later, so both queries are refreshed then too.
      queryClient.invalidateQueries({ queryKey: DELIVERY_STATUS_KEY });
      queryClient.invalidateQueries({ queryKey: DELIVERY_HISTORY_KEY });
    },
  });
}

export function useAbortDelivery() {
  const queryClient = useQueryClient();

  return useMutation({
    mutationFn: () => api.abortDelivery(),
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: DELIVERY_STATUS_KEY });
      queryClient.invalidateQueries({ queryKey: DELIVERY_HISTORY_KEY });
    },
  });
}
