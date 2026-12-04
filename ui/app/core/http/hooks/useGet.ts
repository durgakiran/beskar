import { useCallback, useEffect, useRef, useState } from "react";

const USER_URI = import.meta.env.VITE_USER_SERVER_URL;
const EMPTY_HEADERS: Record<string, any> = {};

export function useGet<T>(path: string, headers: Record<string, any> = {}): [{ isLoading: boolean; data: T; errors: any; response: number }, fetchData: (queryParams?: Record<string, any>) => void] {
    const [isDataFetching, setIsDataFetching] = useState(false);
    const [data, setData] = useState<T>();
    const [errors, setErrors] = useState<unknown>();
    const [response, setResponse] = useState<number>();
    const activeRequest = useRef<AbortController | undefined>(undefined);
    const requestHeaders = headers ?? EMPTY_HEADERS;
    const headersKey = JSON.stringify(requestHeaders);

    const fetchData = useCallback((queryParams?: Record<string, any>) => {
        activeRequest.current?.abort();
        const request = new AbortController();
        activeRequest.current = request;
        setIsDataFetching(true);
        setErrors(undefined);
        const query = queryParams ? `?${new URLSearchParams(queryParams)}` : "";
        fetch(`${USER_URI}/${path}${query}`, {
            credentials: "include", signal: request.signal,
            headers: { "Content-Type": "application/json", ...requestHeaders },
        })
            .then(async (res) => {
                const body = await res.json();
                if (request.signal.aborted) return;
                setResponse(res.status);
                setData(body as T);
            })
            .catch(error => {
                if (!request.signal.aborted) setErrors(error);
            })
            .finally(() => {
                if (!request.signal.aborted) setIsDataFetching(false);
            });
    }, [headersKey, path]);

    useEffect(() => () => activeRequest.current?.abort(), [fetchData]);

    return [{ isLoading: isDataFetching, data, errors, response }, fetchData];
}
