import React, { useState, useEffect, useCallback } from 'react';
import {
  Users,
  RefreshCw,
  AlertCircle,
  Calendar,
  Search,
  FolderKanban,
  UserCheck,
  Eye,
} from 'lucide-react';
import { Card } from '../components/ui/Card';
import { Badge } from '../components/ui/Badge';
import { Button } from '../components/ui/Button';
import { Avatar } from '../components/ui/Avatar';
import { Spinner } from '../components/ui/Spinner';
import { EmptyState } from '../components/ui/EmptyState';
import { employeeApi } from '../lib/employeeApi';
import { ApiClientError } from '../lib/api';
import {
  EmployeeRecord,
  EMPLOYMENT_TYPE_LABELS,
  ManagerRelationshipFilter,
  TeamSummary,
} from '../types/employee';

export interface TeamPageProps {
  onSelectEmployee?: (employeeId: string) => void;
}

export const TeamPage: React.FC<TeamPageProps> = ({ onSelectEmployee }) => {
  const [team, setTeam] = useState<EmployeeRecord[]>([]);
  const [summary, setSummary] = useState<TeamSummary>({
    totalUnique: 0,
    directReportsCount: 0,
    projectMembersCount: 0,
    bothCount: 0,
  });
  const [isLoading, setIsLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);

  const [searchQuery, setSearchQuery] = useState('');
  const [relationshipFilter, setRelationshipFilter] = useState<
    ManagerRelationshipFilter | 'ALL'
  >('ALL');
  const [statusFilter, setStatusFilter] = useState<'ALL' | 'ACTIVE' | 'INACTIVE'>('ALL');

  const loadTeam = useCallback(async () => {
    setIsLoading(true);
    setError(null);
    try {
      const data = await employeeApi.getMyTeamDetails({
        relationship: relationshipFilter !== 'ALL' ? relationshipFilter : undefined,
        status: statusFilter !== 'ALL' ? statusFilter : undefined,
        search: searchQuery.trim() || undefined,
      });
      setTeam(data.team);
      setSummary(data.summary);
    } catch (err) {
      setError(err instanceof ApiClientError ? err.message : 'Failed to load team overview');
    } finally {
      setIsLoading(false);
    }
  }, [relationshipFilter, statusFilter, searchQuery]);

  useEffect(() => {
    loadTeam();
  }, [loadTeam]);

  const hasFilters =
    Boolean(searchQuery.trim()) || relationshipFilter !== 'ALL' || statusFilter !== 'ALL';

  return (
    <div className="space-y-6">
      {/* Header Banner */}
      <div className="bg-white border border-slate-200/90 rounded-2xl p-6 shadow-card flex flex-col sm:flex-row sm:items-center sm:justify-between gap-4">
        <div>
          <h1 className="text-xl font-bold text-slate-900 tracking-tight flex items-center gap-2">
            <Users className="w-5 h-5 text-primary" />
            My Team Overview
          </h1>
          <p className="text-xs text-slate-500 mt-1">
            View employees who directly report to you alongside members of projects where you serve
            as Primary Project Manager.
          </p>
        </div>

        <Button
          variant="outline"
          size="sm"
          onClick={loadTeam}
          leftIcon={<RefreshCw className="w-3.5 h-3.5" />}
        >
          Refresh
        </Button>
      </div>

      {/* Relationship Summary Cards */}
      <div className="grid grid-cols-2 lg:grid-cols-4 gap-4">
        <Card className="p-4">
          <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
            Unique Team Members
          </div>
          <div className="text-2xl font-extrabold text-slate-900 mt-1">{summary.totalUnique}</div>
        </Card>
        <Card className="p-4">
          <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
            Direct Reports
          </div>
          <div className="text-2xl font-extrabold text-primary mt-1">
            {summary.directReportsCount}
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
            Managed Project Members
          </div>
          <div className="text-2xl font-extrabold text-emerald-600 mt-1">
            {summary.projectMembersCount}
          </div>
        </Card>
        <Card className="p-4">
          <div className="text-[11px] font-semibold text-slate-500 uppercase tracking-wider">
            In Both Groups
          </div>
          <div className="text-2xl font-extrabold text-indigo-600 mt-1">{summary.bothCount}</div>
        </Card>
      </div>

      {/* Search & Filters */}
      <div className="flex flex-col md:flex-row md:items-center gap-3">
        <div className="relative flex-1">
          <Search className="w-4 h-4 text-slate-400 absolute left-3 top-1/2 -translate-y-1/2" />
          <input
            type="text"
            placeholder="Search by name, email, employee code, or project..."
            value={searchQuery}
            onChange={(e) => setSearchQuery(e.target.value)}
            className="w-full h-9.5 pl-9 pr-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-800 focus:outline-none focus:ring-2 focus:ring-primary/20 focus:border-primary"
          />
        </div>

        <select
          value={statusFilter}
          onChange={(e) => setStatusFilter(e.target.value as 'ALL' | 'ACTIVE' | 'INACTIVE')}
          aria-label="Filter team by status"
          className="h-9.5 px-3 text-xs bg-white border border-slate-200 rounded-lg text-slate-700 cursor-pointer"
        >
          <option value="ALL">All Statuses</option>
          <option value="ACTIVE">Active</option>
          <option value="INACTIVE">Inactive</option>
        </select>

        <div className="flex items-center gap-1.5 flex-wrap">
          {(
            [
              { id: 'ALL', label: 'All' },
              { id: 'DIRECT_REPORT', label: 'Direct Reports' },
              { id: 'PROJECT_MEMBER', label: 'Project Members' },
              { id: 'BOTH', label: 'Both' },
            ] as const
          ).map((opt) => (
            <button
              key={opt.id}
              type="button"
              onClick={() => setRelationshipFilter(opt.id)}
              className={`px-3 py-1.5 rounded-lg text-xs font-medium border transition-colors cursor-pointer ${
                relationshipFilter === opt.id
                  ? 'bg-primary text-white border-primary'
                  : 'bg-white text-slate-600 border-slate-200 hover:bg-slate-50'
              }`}
            >
              {opt.label}
            </button>
          ))}
        </div>
      </div>

      {isLoading ? (
        <div className="flex items-center justify-center p-16 text-slate-500 gap-2">
          <Spinner size="md" />
          <span className="text-xs">Loading team members...</span>
        </div>
      ) : error ? (
        <div className="p-6 bg-red-50 border border-red-200 rounded-xl flex items-center justify-between text-xs text-red-700">
          <div className="flex items-center gap-2">
            <AlertCircle className="w-4 h-4 text-red-500" />
            <span>{error}</span>
          </div>
          <Button size="sm" variant="outline" onClick={loadTeam}>
            Retry
          </Button>
        </div>
      ) : team.length === 0 ? (
        <EmptyState
          icon={<Users className="w-6 h-6" />}
          title={hasFilters ? 'No matching team members' : 'No team members assigned yet'}
          description={
            hasFilters
              ? 'Try clearing your search or relationship filters.'
              : 'Direct reports assigned by HR/Admin and active members on projects you manage will appear here without duplicates.'
          }
          actionLabel={hasFilters ? 'Clear Filters' : undefined}
          onAction={
            hasFilters
              ? () => {
                  setSearchQuery('');
                  setRelationshipFilter('ALL');
                  setStatusFilter('ALL');
                }
              : undefined
          }
        />
      ) : (
        <div className="grid grid-cols-1 md:grid-cols-2 lg:grid-cols-3 gap-4">
          {team.map((member) => {
            const ctx = member.relationshipContext;
            const isInactive =
              !member.user.isActive ||
              member.employeeProfile?.employmentStatus === 'INACTIVE';

            return (
              <Card
                key={member.user._id}
                className={`p-5 flex flex-col justify-between gap-4 ${
                  isInactive ? 'bg-slate-50/70 opacity-90' : ''
                }`}
              >
                <div className="space-y-3">
                  <div className="flex items-start justify-between gap-3">
                    <div className="flex items-center gap-3 min-w-0">
                      <Avatar
                        name={member.user.fullName}
                        src={member.user.avatarUrl || undefined}
                        size="md"
                      />
                      <div className="min-w-0">
                        <h3 className="text-sm font-bold text-slate-900 truncate">
                          {member.user.fullName}
                        </h3>
                        <p className="text-xs text-slate-500 truncate">{member.user.email}</p>
                      </div>
                    </div>
                    <Badge variant={isInactive ? 'error' : 'success'} size="sm" dot>
                      {isInactive ? 'Inactive' : 'Active'}
                    </Badge>
                  </div>

                  {/* Relationship Distinction Badges */}
                  <div className="flex flex-wrap items-center gap-1.5">
                    {ctx?.isDirectReport && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-indigo-50 text-indigo-700 border border-indigo-200">
                        <UserCheck className="w-3 h-3" />
                        Direct Report
                      </span>
                    )}
                    {ctx?.isProjectMember && (
                      <span className="inline-flex items-center gap-1 px-2 py-0.5 rounded-full text-[10px] font-semibold bg-emerald-50 text-emerald-700 border border-emerald-200">
                        <FolderKanban className="w-3 h-3" />
                        Project Member
                      </span>
                    )}
                  </div>

                  {ctx?.managedProjects && ctx.managedProjects.length > 0 && (
                    <div className="flex flex-wrap gap-1.5">
                      {ctx.managedProjects.map((proj) => (
                        <span
                          key={proj._id}
                          className="text-[10px] font-mono font-semibold px-2 py-0.5 rounded bg-slate-100 text-slate-700 border border-slate-200"
                          title={proj.name}
                        >
                          {proj.key} &bull; {proj.name}
                        </span>
                      ))}
                    </div>
                  )}
                </div>

                <div className="pt-3 border-t border-slate-100 flex items-center justify-between gap-2 text-[11px] text-slate-500">
                  <div className="space-y-0.5">
                    <div className="font-mono font-semibold text-slate-700">
                      {member.employeeProfile?.employeeCode || '—'}
                    </div>
                    <div className="text-[10px] text-slate-400 flex items-center gap-1">
                      <span>
                        {member.employeeProfile
                          ? EMPLOYMENT_TYPE_LABELS[member.employeeProfile.employmentType] ||
                            member.employeeProfile.employmentType
                          : ''}
                      </span>
                      {member.employeeProfile?.joiningDate && (
                        <>
                          <span>&bull;</span>
                          <Calendar className="w-3 h-3" />
                          <span>
                            {new Date(member.employeeProfile.joiningDate).toLocaleDateString()}
                          </span>
                        </>
                      )}
                    </div>
                  </div>

                  {onSelectEmployee && (
                    <Button
                      size="sm"
                      variant="ghost"
                      onClick={() => onSelectEmployee(member.user._id)}
                      leftIcon={<Eye className="w-3.5 h-3.5" />}
                      className="text-xs h-8 shrink-0"
                    >
                      Details
                    </Button>
                  )}
                </div>
              </Card>
            );
          })}
        </div>
      )}
    </div>
  );
};
