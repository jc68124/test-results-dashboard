import {
	type FullSpec,
	FullSpecSchema,
	type SpecSummary,
	SpecSummarySchema,
	PaginatedApiMeta,
	PaginatedApiSuccess,
	SpecResultFilter,
} from '@jc68124/test-results-dashboard-api-types';
import { z } from 'zod';
import { apiRequest, Options } from './core';

export function getRunSpecs(
	projectPublicId: string,
	runPublicId: string,
	page: number,
	pageSize: number,
	result: SpecResultFilter = SpecResultFilter.All,
	options: Options = {}
): Promise<PaginatedApiSuccess<FullSpec[]>> {
	const searchParams = new URLSearchParams({
		page: page.toString(),
		pageSize: pageSize.toString(),
	});

	if (result !== SpecResultFilter.All) {
		searchParams.set('result', result);
	}

	return apiRequest<FullSpec[], PaginatedApiMeta>(
		`/api/projects/${projectPublicId}/runs/${runPublicId}/specs?${searchParams.toString()}`,
		z.array(FullSpecSchema),
		{
			method: 'GET',
			apiFetcher: options.apiFetcher,
		}
	);
}

export function getSpecSummaries(
	projectPublicId: string,
	runPublicId: string,
	page: number,
	failedOnly: boolean,
): Promise<PaginatedApiSuccess<SpecSummary[]>> {
	const params = new URLSearchParams({ view: 'summary', page: String(page), pageSize: '25' });
	if (failedOnly) params.set('result', SpecResultFilter.Failed);

	return apiRequest<SpecSummary[], PaginatedApiMeta>(
		`/api/projects/${projectPublicId}/runs/${runPublicId}/specs?${params}`,
		z.array(SpecSummarySchema),
	);
}
