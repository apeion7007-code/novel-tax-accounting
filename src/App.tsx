import { useExcelHandlers } from './hooks/useExcelHandlers';
import { usePdfHandlers } from './hooks/usePdfHandlers';
import { useLatestRequestGuard } from './hooks/useLatestRequestGuard';
import { useState, useEffect, useMemo, useRef, useCallback } from 'react';
import type { SetStateAction } from 'react';
import {
  Users,
  UserCheck,
  Lock,
  LogOut,
  X,
  CheckCircle2,
  BarChart3,
} from 'lucide-react';

import { generateHometaxFile, generateFreelancerHometaxFile } from './utils/hometaxGenerator';
import { ConsentPage } from './components/ConsentPage';
import { ContractPage } from './components/ContractPage';
import { HometaxExcelSyncModal } from './components/modals/HometaxExcelSyncModal';
import { SaveSyncStatusModal, type SyncStatus } from './components/modals/SaveSyncStatusModal';
import { GlobalCustomerSearchModal } from './components/modals/GlobalCustomerSearchModal';

import { DashboardView } from './components/views/DashboardView';
import { ChangePasswordView } from './components/views/ChangePasswordView';
import { StaffManagementView } from './components/views/StaffManagementView';
import { CustomerListView } from './components/views/CustomerListView';
import { AuthView } from './components/views/AuthView';
import { RegistrationView } from './components/views/RegistrationView';
import { HometaxValidatorView } from './components/views/HometaxValidatorView';
import { ContractTemplateManagerView } from './components/views/ContractTemplateManagerView';

import { recalculateYearData } from './utils/taxCalculator';
import {
  supabase,
  saveRegistrationToSupabase,
  fetchTeamsFromSupabase,
  fetchManagersFromSupabase,
  createTeamInSupabase,
  deleteTeamInSupabase,
  updateManagerTeamInSupabase,
  approveManagerInSupabase,
  deleteManagerInSupabase,
  createManagerInSupabase,
  deleteClientsFromSupabase,
  updateClientManagerInSupabase,
  cleanRegNum,
  formatForeignerNumber
} from './utils/supabaseClient';
import { calculateCombinedRefund } from './utils/combinedTaxCalculator';
import { syncClientList } from './services/clientListSync';
import { clearClientListCache } from './services/clientListCache';
import { applyLocalEdits, clearLocalEdits, loadLocalEdits, recordLocalChanges } from './services/clientListLocalEdits';
import { useAutoReductionPeriod } from './hooks/useAutoReductionPeriod';
import { askDuplicateDecision, findClientsByRegNum } from './services/duplicateClientCheck';
import { withTimeout, TimeoutError } from './utils/withTimeout';
import {
  REFUND_STATUSES,
  EXCLUDED_REFUND_STATUSES,
  isFeeCompletedStatus,
  normalizeRefundStatus
} from './constants/refundStatus';



// Define customer interface
export interface Customer {
  id: number;
  uuid?: string;
  managerId?: string;
  registeredDate: string;
  nationality: string;
  name: string;
  birthDate: string;
  visa: string;
  companyName: string;
  refundStatus: string;
  submissionStatus: string;
  monthlyRent: string;
  claimDate: string;
  additionalApplyDate?: string;
  additionalPerformance: number;
  managerCountry: string;
  managerName: string;
  phone?: string;
  consentStatus?: string;
  arcImageUrl?: string;
  signatureImageUrl?: string;
  visaExpireDate?: string;
  isNextYearApply?: boolean;
}

// Define manager interface
export interface Manager {
  name: string;
  country: string;
  email: string;
  phone: string;
  activeCount: number;
}

// Define Toast interface
interface Toast {
  message: string;
  type: 'success' | 'error' | 'info';
}

// Dynamic Country Code mapping helpers
const DEFAULT_COUNTRY_CODES: Record<string, string> = {
  vi: '베트남',
  mm: '미얀마',
  np: '네팔',
  kh: '캄보디아',
  id: '인도네시아',
  th: '태국',
  ph: '필리핀',
  lk: '스리랑카',
  bd: '방글라데시',
  uz: '우즈베키스탄',
  pk: '파키스탄',
  mn: '몽골',
  kg: '키르기스스탄',
  kz: '카자흐스탄',
  cn: '중국',
  kr: '한국',
  ko: '고려인',
  all: 'ALL'
};

const getCountryFromPath = (dbTeams: any[]): string | null => {
  const parts = window.location.pathname.split('/').filter(Boolean);
  const code = parts[0]?.toLowerCase();
  if (!code) return null;

  if (code === 'all') return 'ALL';

  if (dbTeams && dbTeams.length > 0) {
    const matched = dbTeams.find(t => t.code && t.code.trim().toLowerCase() === code);
    if (matched) {
      const name = matched.name ? matched.name.replace(/팀$/, '').trim() : '';
      if (name === '관리자') return 'ALL';
      return name;
    }
  }

  return DEFAULT_COUNTRY_CODES[code] || null;
};

const getCodeFromCountry = (dbTeams: any[], country: string): string => {
  if (!country) return 'all';
  if (country === 'ALL' || country === '관리자') return 'all';

  const cleanCountry = country.replace(/팀$/, '').trim();
  if (cleanCountry === '관리자') return 'all';

  if (dbTeams && dbTeams.length > 0) {
    const matched = dbTeams.find(t => {
      const cleanTeam = t.name ? t.name.replace(/팀$/, '').trim() : '';
      return cleanTeam === cleanCountry;
    });
    if (matched && matched.code) {
      return matched.code.trim().toLowerCase();
    }
  }

  const entry = Object.entries(DEFAULT_COUNTRY_CODES).find(([_, value]) => value === cleanCountry);
  return entry ? entry[0] : 'all';
};

function App() {
  // Authentication State
  const [isLoggedIn, setIsLoggedIn] = useState<boolean>(false);
  const [isSessionChecking, setIsSessionChecking] = useState<boolean>(true);
  const [currentManager, setCurrentManager] = useState<any>(null);

  // Country URL routing state
  const [pathCountry, setPathCountry] = useState<string>(() => getCountryFromPath([]) || 'ALL');

  // Navigation State: customer = List View, registration = Register/Detail View, dashboard = Analytics Dashboard, staff = Staff View, password = Password View, consent = Client Consent View, validator = Hometax Validator View, contract = Client Contract View, contractManager = Contract Template Manager View
  const [currentView, setCurrentView] = useState<'customer' | 'registration' | 'dashboard' | 'staff' | 'password' | 'consent' | 'validator' | 'contract' | 'contractManager'>('customer');
  const [isHometaxExcelSyncModalOpen, setIsHometaxExcelSyncModalOpen] = useState<boolean>(false);
  const [saveSyncModalState, setSaveSyncModalState] = useState<{
    isOpen: boolean;
    status: SyncStatus;
    customerName: string;
    isUpdate: boolean;
    serial?: number;
    errorMessage?: string;
  }>({
    isOpen: false,
    status: 'syncing',
    customerName: '',
    isUpdate: false
  });
  const [consentToken, setConsentToken] = useState<string | null>(null);
  const [tempInlineEdits, setTempInlineEdits] = useState<Record<number, { nationality?: string; managerName?: string; managerCountry?: string }>>({});

  // Tab control state
  const [selectedTab, setSelectedTab] = useState<'all' | 'inProgress' | 'feeCompleted' | 'nextYear'>('all');

  // Reset page when tab changes
  useEffect(() => {
    setCurrentPage(1);
  }, [selectedTab]);

  // Customer List State
  const [customers, setCustomers] = useState<Customer[]>([
    {
      id: 24707,
      registeredDate: '26. 7. 15.',
      nationality: '인도네시아',
      name: 'HASANUDDIN',
      birthDate: '890528-5580013',
      visa: 'E10',
      companyName: '자이코마린주식회사',
      refundStatus: '◎경정상담중',
      submissionStatus: '◎재직회사재출',
      monthlyRent: '아니오',
      claimDate: '-',
      additionalPerformance: 0,
      managerCountry: '인도네시아',
      managerName: 'Gaby',
    },
    {
      id: 24706,
      registeredDate: '26. 7. 15.',
      nationality: '네팔',
      name: 'ACHARYA BISHNU',
      birthDate: '940927-5260047',
      visa: 'E10',
      companyName: '농업회사법인(주)에버그린풍성지',
      refundStatus: '대기',
      submissionStatus: '◎제출이력없음',
      monthlyRent: '아니오',
      claimDate: '-',
      additionalPerformance: 0,
      managerCountry: '네팔',
      managerName: '레누카',
    },
    {
      id: 24705,
      registeredDate: '26. 7. 15.',
      nationality: '네팔',
      name: 'LAPCHA SUMAN',
      birthDate: '960809-5900027',
      visa: '-',
      companyName: '-',
      refundStatus: '◎경정상담중',
      submissionStatus: '◎제출이력없음',
      monthlyRent: '아니오',
      claimDate: '-',
      additionalPerformance: 0,
      managerCountry: '네팔',
      managerName: '레누카',
    },
    {
      id: 24704,
      registeredDate: '26. 7. 15.',
      nationality: '네팔',
      name: 'RAI KRISHNA KUMAR',
      birthDate: '920109-5140509',
      visa: '-',
      companyName: '(주)라임텍',
      refundStatus: '※감면명세서요청중',
      submissionStatus: '◎제출이력없음',
      monthlyRent: '아니오',
      claimDate: '-',
      additionalPerformance: 0,
      managerCountry: '네팔',
      managerName: '레누카',
    },
    {
      id: 24703,
      registeredDate: '26. 7. 15.',
      nationality: '인도네시아',
      name: 'SONHAJI',
      birthDate: '820723-5580014',
      visa: 'E10',
      companyName: '-',
      refundStatus: '◎경정상담중',
      submissionStatus: '◎제출이력없음',
      monthlyRent: '아니오',
      claimDate: '-',
      additionalPerformance: 0,
      managerCountry: '인도네시아',
      managerName: 'Gaby',
    },
    {
      id: 24702,
      registeredDate: '26. 7. 15.',
      nationality: '네팔',
      name: 'GHIMIRE HARI SARAN',
      birthDate: '900327-5180307',
      visa: '-',
      companyName: '(주)낙농산업',
      refundStatus: '♥경정청구완료',
      submissionStatus: '◎제출이력없음',
      monthlyRent: '아니오',
      claimDate: '-',
      additionalPerformance: 0,
      managerCountry: '네팔',
      managerName: '레누카',
    },
    {
      id: 24701,
      registeredDate: '26. 7. 15.',
      nationality: '네팔',
      name: 'CHHETRI ARJUN BAHADUR',
      birthDate: '901214-5760193',
      visa: '-',
      companyName: '서앤디전자-음성공장',
      refundStatus: '세로경정청구중',
      submissionStatus: '◎재직회사재출',
      monthlyRent: '아니오',
      claimDate: '-',
      additionalPerformance: 0,
      managerCountry: '네팔',
      managerName: '레누카',
    },
    {
      id: 24700,
      registeredDate: '26. 7. 15.',
      nationality: '네팔',
      name: 'THAPA JANAK BAHADUR',
      birthDate: '870820-5140106',
      visa: '-',
      companyName: '민성소트',
      refundStatus: '◎경정상담중',
      submissionStatus: '◎이전회사재출',
      monthlyRent: '아니오',
      claimDate: '-',
      additionalPerformance: 0,
      managerCountry: '네팔',
      managerName: '레누카',
    },
    {
      id: 24699,
      registeredDate: '26. 7. 15.',
      nationality: '인도네시아',
      name: 'KHAFIDUMAN',
      birthDate: '980201-5520034',
      visa: 'E10',
      companyName: '신형해수산(이인심)',
      refundStatus: '◎경정상담중',
      submissionStatus: '◎제출이력없음',
      monthlyRent: '아니오',
      claimDate: '-',
      additionalPerformance: 0,
      managerCountry: '인도네시아',
      managerName: 'Gaby',
    },
    {
      id: 24698,
      registeredDate: '26. 7. 15.',
      nationality: '파키스탄',
      name: 'KHAN NABEEL',
      birthDate: '940207-5320028',
      visa: 'E7',
      companyName: '(주)원신 경주외동공장',
      refundStatus: '◎경정상담중',
      submissionStatus: '◎제출이력없음',
      monthlyRent: '아니오',
      claimDate: '-',
      additionalPerformance: 0,
      managerCountry: '파키스탄',
      managerName: '아드난',
    },
  ]);

  // 직원 조작(상태·담당자 변경, 등록, 삭제)으로 목록을 바꿀 때 사용: 바뀐 고객을 기록해 두어
  // 백그라운드 동기화가 오래된 목록으로 덮어쓰지 않게 함 (서버 동기화 결과는 setCustomers 직접 사용)
  const updateCustomersLocally = useCallback((action: SetStateAction<Customer[]>) => {
    setCustomers(prev => {
      const next = typeof action === 'function' ? action(prev) : action;
      recordLocalChanges(prev, next);
      return next;
    });
  }, []);

  // 고객 저장 진행 중 여부 (연속 클릭으로 저장이 두 번 실행되는 것 방지)
  const isSavingRegistrationRef = useRef(false);

  // Staff State
  const [managers] = useState<Manager[]>([
    { name: 'Gaby', country: '인도네시아', email: 'gaby@novel-tax.kr', phone: '010-1234-5678', activeCount: 3 },
    { name: '레누카', country: '네팔', email: 'renuka@novel-tax.kr', phone: '010-2345-6789', activeCount: 6 },
    { name: '아드난', country: '파키스탄', email: 'adnan@novel-tax.kr', phone: '010-3456-7890', activeCount: 1 },
    { name: '타리크', country: '방글라데시', email: 'tariq@novel-tax.kr', phone: '010-4567-8901', activeCount: 0 },
    { name: '사비르', country: '우즈베키스탄', email: 'sabir@novel-tax.kr', phone: '010-5678-9012', activeCount: 0 },
  ]);

  // Selected Row IDs (for list view check/delete)
  const [selectedIds, setSelectedIds] = useState<number[]>([]);

  // Filter & Search
  const [searchQuery, setSearchQuery] = useState<string>('');
  const [selectedNationality, setSelectedNationality] = useState<string>('');
  const [selectedRefundStatus, setSelectedRefundStatus] = useState<string>('');
  const [selectedManager, setSelectedManager] = useState<string>('');
  const [filterBeforeDate, setFilterBeforeDate] = useState<string>('');
  const [filterCompanyName, setFilterCompanyName] = useState<string>('');
  const [filterVisaType, setFilterVisaType] = useState<string>('');
  const [filterBirthDate, setFilterBirthDate] = useState<string>('');
  const [filterForeignerNumber, setFilterForeignerNumber] = useState<string>('');
  const [filterRegDate, setFilterRegDate] = useState<string>('');
  const [filterMonthlyRent, setFilterMonthlyRent] = useState<string>('');

  // Dashboard Filter State
  const [dashYearFilter, setDashYearFilter] = useState<string>('전체');
  const [dashMonthFilter, setDashMonthFilter] = useState<string>('전체');

  // UI state
  const [isFilterModalOpen, setIsFilterModalOpen] = useState<boolean>(false);
  const [toast, setToast] = useState<Toast | null>(null);
  const [currentPage, setCurrentPage] = useState<number>(1);
  const itemsPerPage = 50;

  // Supabase Staff Management State (Team & Manager)
  const [dbTeams, setDbTeams] = useState<any[]>([]);
  const [dbManagers, setDbManagers] = useState<any[]>([]);
  const urlRegistrationOpenedRef = useRef<number | null>(null);
  // 고객 상세 불러오기 경합 방지 (늦게 도착한 이전 고객 응답 폐기)
  const { beginRequest: beginCustomerLoad, isLatestRequest: isLatestCustomerLoad } = useLatestRequestGuard();
  const initialUrlParamsRef = useRef<URLSearchParams>(new URLSearchParams(window.location.search));
  const [consultMemos, setConsultMemos] = useState<any[]>([]);
  const [managerPage, setManagerPage] = useState<number>(1);
  const managerItemsPerPage = 10;

  // Dynamic All Available Teams/Countries List (Combining DB teams, default teams, and customer nationalities)
  const availableTeamList = useMemo(() => {
    const teams = new Set<string>();
    if (dbTeams && dbTeams.length > 0) {
      dbTeams.forEach(t => {
        if (t && t.name && t.name !== '관리자' && t.name !== '관리자팀') {
          teams.add(t.name.replace(/팀$/, '').trim());
        }
      });
    }
    ['미얀마', '인도네시아', '베트남', '캄보디아', '몽골', '네팔', '방글라데시', '우즈베키스탄', '파키스탄', '필리핀', '태국', '스리랑카'].forEach(c => teams.add(c));
    if (customers && customers.length > 0) {
      customers.forEach(c => {
        if (c && c.nationality && c.nationality !== '관리자' && c.nationality !== '관리자팀') {
          teams.add(c.nationality);
        }
      });
    }
    return Array.from(teams).filter(Boolean);
  }, [dbTeams, customers]);

  const isSuperAdmin = useMemo(() => {
    if (!currentManager) return false;
    return Boolean(
      currentManager.email === 'admin@novel.com' ||
      currentManager.isAdmin ||
      currentManager.teamId === 1 ||
      (currentManager.name && (currentManager.name.includes('관리자') || currentManager.name.toLowerCase().includes('admin'))) ||
      (currentManager.email && currentManager.email.toLowerCase().includes('admin'))
    );
  }, [currentManager]);

  // Dynamic Available Managers List (All for Super Admin, Single for Regular Manager)
  const availableManagerList = useMemo(() => {
    if (!isSuperAdmin && currentManager?.name) {
      return [currentManager.name.trim()];
    }
    const names = new Set<string>();
    if (dbManagers && dbManagers.length > 0) {
      dbManagers.forEach(m => { if (m && m.name && m.name.trim()) names.add(m.name.trim()); });
    }
    return Array.from(names).filter(Boolean).sort((a, b) => a.localeCompare(b, 'ko-KR'));
  }, [dbManagers, isSuperAdmin, currentManager]);

  const currentManagerCountry = useMemo(() => {
    if (!currentManager) return null;
    // 이메일이 admin@novel.com이거나, isAdmin 플래그가 true이거나, 소속 팀ID가 1(관리자팀)이거나 이름에 '관리자'/'admin'이 포함된 경우 ALL 권한 부여
    if (
      currentManager.email === 'admin@novel.com' ||
      currentManager.isAdmin ||
      currentManager.teamId === 1 ||
      (currentManager.name && (currentManager.name.includes('관리자') || currentManager.name.toLowerCase().includes('admin'))) ||
      (currentManager.email && currentManager.email.toLowerCase().includes('admin'))
    ) {
      return 'ALL';
    }
    const team = dbTeams.find(t => t.id === currentManager.teamId);
    if (team) {
      const cleanName = team.name ? team.name.replace(/팀$/, '').trim() : '';
      if (cleanName === '관리자') return 'ALL';
      return cleanName || null;
    }
    return null;
  }, [currentManager, dbTeams]);




  // 슈퍼베이스 고객 전수 찾기 모달 상태
  const [isGlobalCustomerSearchOpen, setIsGlobalCustomerSearchOpen] = useState<boolean>(false);
  const [globalSearchInitialKeyword, setGlobalSearchInitialKeyword] = useState<string>('');

  // Hometax Submitter Modal States & Persistence
  const [isHometaxModalOpen, setIsHometaxModalOpen] = useState<boolean>(false);
  const [hometaxSubmitter, setHometaxSubmitter] = useState(() => {
    try {
      const saved = localStorage.getItem('hometax_submitter');
      if (saved) {
        return JSON.parse(saved);
      }
    } catch (e) {
      console.warn('Failed to load hometax_submitter from localStorage:', e);
    }
    return {
      submitterType: '1', // 1: 세무대리인, 2: 법인, 3: 개인
      taxOfficeCode: '120', // Default 종로세무서
      agentNum: '',
      hometaxId: '',
      bizNum: '',
      companyName: '',
      deptName: '세무부',
      managerName: '',
      managerPhone: '',
      targetYear: '2025'
    };
  });

  useEffect(() => {
    try {
      localStorage.setItem('hometax_submitter', JSON.stringify(hometaxSubmitter));
    } catch (e) {
      console.warn('Failed to save hometax_submitter to localStorage:', e);
    }
  }, [hometaxSubmitter]);

  const handleDownloadHometaxFile = () => {
    if (selectedIds.length === 0) {
      showToast('제출할 고객을 선택해 주세요.', 'error');
      return;
    }
    setIsHometaxModalOpen(true);
  };

  const handleGenerateHometaxFile = async (type: 'wage' | 'freelancer') => {
    if (selectedIds.length === 0) {
      showToast('제출할 고객을 선택해 주세요.', 'error');
      return;
    }

    if (!hometaxSubmitter.agentNum || !hometaxSubmitter.bizNum || !hometaxSubmitter.companyName) {
      showToast('세무대리인 정보 설정이 필요합니다. 먼저 [국세청 홈택스 전산매체 파일 생성]을 통해 설정해 주세요.', 'error');
      setIsHometaxModalOpen(true);
      return;
    }

    try {
      showToast('국세청 제출용 데이터를 불러오는 중입니다...', 'info');

      // 1. Fetch Client records from Supabase matching the selected serial numbers
      const { data: dbClients, error: clientErr } = await supabase
        .from('Client')
        .select('*')
        .in('serial', selectedIds);

      if (clientErr || !dbClients || dbClients.length === 0) {
        showToast('고객 상세 정보를 불러오지 못했습니다.', 'error');
        return;
      }

      const clientIds = dbClients.map(c => c.id).filter(Boolean);

      // 2. Fetch YearEndData records for these clients
      const { data: dbYearData, error: yearErr } = await supabase
        .from('YearEndData')
        .select('*')
        .in('clientId', clientIds);

      if (yearErr) {
        showToast('고객의 연말정산 소득 정보를 불러오지 못했습니다.', 'error');
        return;
      }

      // 3. Construct the detailed clients structure
      const yr = hometaxSubmitter.targetYear;

      const clientsWithData = dbClients.map(c => {
        const cYearRecords = dbYearData ? dbYearData.filter(y => y.clientId === c.id) : [];
        const yearsMap: Record<string, any> = {};
        const freelancerYearsMap: Record<string, any> = {};

        cYearRecords.forEach(y => {
          if (y.companyName && !y.freelancerActive) {
            // Wage record
            yearsMap[String(y.year)] = {
              active: true,
              workPlace: y.companyName || '',
              businessNumber: y.companyRegNo || '',
              salaryTotal: y.netSalary || 0,
              totalSalary: y.netSalary || 0,
              taxBase: y.calculatedTax || 0,
              childReduction: y.smallBusinessDeduction || 0,
              appliedTaxReduction: y.smallBusinessDeduction || 0,
              decisionTax: y.determinedTax || 0,
              originalDeterminedTax: y.determinedTax || 0,
              decisionTaxApplyAmt: y.changedDeterminedTax || 0,
              recalcDeterminedTax: y.changedDeterminedTax || 0,
              localTaxApplyAmt: y.changedLocalTax || 0,
              recalcLocalTax: y.changedLocalTax || 0,
              expectedRefundNational: y.determinedTaxRefund || 0,
              refundExpectNational: y.determinedTaxRefund || 0,
              expectedRefundLocal: y.localTaxRefund || 0,
              refundExpectLocal: y.localTaxRefund || 0,
              rentRefundTotal: y.rentRefundTotal || 0,
              rentRefundExpectNational: y.rentRefundExpectNational || 0,
              rentRefundExpectLocal: y.rentRefundExpectLocal || 0
            };
          } else if (y.freelancerActive || !y.companyName) {
            // Freelancer record
            freelancerYearsMap[String(y.year)] = {
              active: true,
              workPlace: y.freelancerCompanyName || '',
              businessNumber: y.freelancerCompanyRegNo || '',
              totalIncome: y.freelancerNetSalary || 0,
              withholdingTax3: y.freelancerDeterminedTax || 0,
              localTax03: y.freelancerLocalTax || 0,
              refundExpectNational: y.freelancerRefundExpectNational || 0,
              refundExpectLocal: y.freelancerRefundExpectLocal || 0,
              incomeTypeCode: y.freelancerIncomeTypeCode || '940909'
            };
          }
        });

        return {
          id: c.serial,
          consentStatus: c.consentStatus || '대기',
          name: c.name || '',
          regNum: c.regNum || '',
          foreignerNumber: formatForeignerNumber(c.regNum || ''),
          nationality: c.country || '',
          isMonthlyRent: c.isMonthlyTenant ? '가' : '부',
          landlordName: c.landlordName || '',
          landlordRegNum: c.landlordRegNum || '',
          rentHousingType: c.rentHousingType || '',
          rentHousingSize: c.rentHousingSize || '',
          rentLeaseStart: c.rentLeaseStart || '',
          rentLeaseEnd: c.rentLeaseEnd || '',
          monthlyRentFee: c.monthlyRentFee || '',
          residentRegisterAddress: c.address || '',
          dependentsCount: c.dependentsCount || 0,
          seniorCount: c.seniorCount || 0,
          disabledCount: c.disabledCount || 0,
          childCount: c.childCount || 0,
          years: yearsMap,
          freelancerYears: freelancerYearsMap
        };
      }).filter(c => {
        const isConsentApproved = c.consentStatus === '수임완료';
        if (type === 'wage') {
          const yrData = c.years?.[yr];
          const hasSalary = yrData && (yrData.salaryTotal || yrData.totalSalary);
          return hasSalary && isConsentApproved;
        } else {
          const yrData = c.freelancerYears?.[yr];
          const hasIncome = yrData && yrData.totalIncome > 0;
          return hasIncome && isConsentApproved;
        }
      });

      if (clientsWithData.length === 0) {
        showToast(`${yr}년도 ${type === 'wage' ? '근로정산' : '프리랜서'} 소득 데이터가 있고 수임동의가 완료된 고객이 없습니다.`, 'error');
        return;
      }

      let blob: Blob;
      let filename: string;
      if (type === 'wage') {
        blob = generateHometaxFile(hometaxSubmitter, clientsWithData);
        filename = `근로소득지급명세서_${yr}_제출용.txt`;
      } else {
        blob = generateFreelancerHometaxFile(hometaxSubmitter, clientsWithData);
        filename = `사업소득지급명세서_${yr}_제출용.txt`;
      }

      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);

      showToast(`${clientsWithData.length}명의 ${type === 'wage' ? '근로소득' : '사업소득(프리랜서)'} 전산매체 파일 다운로드가 완료되었습니다.`, 'success');
      setIsHometaxModalOpen(false);
    } catch (e: any) {
      console.error(e);
      showToast(`전산매체 파일 생성 실패: ${e.message}`, 'error');
    }
  };

  const [isAddManagerModalOpen, setIsAddManagerModalOpen] = useState<boolean>(false);
  const [newManagerData, setNewManagerData] = useState({
    name: '',
    teamId: '',
    phone: '',
    email: '',
    address: '',
    facebookMessenger: ''
  });

  const handleSaveNewManager = async (e: React.FormEvent) => {
    e.preventDefault();
    if (!newManagerData.name.trim()) {
      showToast('매니저 이름을 입력해 주세요.', 'error');
      return;
    }
    if (!newManagerData.teamId) {
      showToast('소속 팀을 선택해 주세요.', 'error');
      return;
    }

    showToast('신규 매니저를 등록하는 중입니다...', 'info');
    const res = await createManagerInSupabase({
      name: newManagerData.name.trim(),
      teamId: Number(newManagerData.teamId),
      phone: newManagerData.phone,
      email: newManagerData.email,
      address: newManagerData.address,
      facebookMessenger: newManagerData.facebookMessenger
    });

    if (res.success) {
      showToast(`${newManagerData.name} 매니저가 성공적으로 등록되었습니다.`, 'success');
      setIsAddManagerModalOpen(false);
      setNewManagerData({ name: '', teamId: '', phone: '', email: '', address: '', facebookMessenger: '' });
      loadStaffData();
    } else {
      showToast(`매니저 등록 실패: ${res.error}`, 'error');
    }
  };

  const loadStaffData = async () => {
    const teams = await fetchTeamsFromSupabase();
    const mgrs = await fetchManagersFromSupabase();
    setDbTeams(teams);
    setDbManagers(mgrs);
  };

  // Team & Manager Handlers
  const handleCreateTeam = async () => {
    const teamName = window.prompt('신규 생성할 팀 이름을 입력하세요 (예: 파키스탄, 베트남팀):');
    if (!teamName || !teamName.trim()) return;

    const teamCode = window.prompt('해당 팀의 주소창용 영문 코드(2자리)를 입력하세요 (예: pk, vi):');
    if (!teamCode || !teamCode.trim()) return;

    showToast('팀을 생성하는 중입니다...', 'info');
    const res = await createTeamInSupabase(teamName.trim(), teamCode.trim());
    if (res.success) {
      showToast(`'${teamName}' 팀이 성공적으로 생성되었습니다.`, 'success');
      loadStaffData();
    } else {
      showToast(`팀 생성 실패: ${res.error}`, 'error');
    }
  };

  const handleDeleteTeam = async (teamId: number, teamName: string) => {
    if (!window.confirm(`'${teamName}' 팀을 삭제하시겠습니까?`)) return;

    showToast('팀을 삭제하는 중입니다...', 'info');
    const res = await deleteTeamInSupabase(teamId);
    if (res.success) {
      showToast(`'${teamName}' 팀이 삭제되었습니다.`, 'info');
      loadStaffData();
    } else {
      showToast(`팀 삭제 실패: ${res.error}`, 'error');
    }
  };

  const handleUpdateManagerTeam = async (managerId: string, newTeamId: number) => {
    const res = await updateManagerTeamInSupabase(managerId, newTeamId);
    if (res.success) {
      showToast('매니저 소속 팀이 업데이트되었습니다.', 'success');
      setDbManagers(prev => prev.map(m => m.id === managerId ? { ...m, teamId: newTeamId } : m));
    } else {
      showToast(`팀 변경 실패: ${res.error}`, 'error');
    }
  };

  const handleApproveManager = async (managerId: string, managerName: string) => {
    const res = await approveManagerInSupabase(managerId);
    if (res.success) {
      showToast(`${managerName} 매니저 가입이 승인되었습니다.`, 'success');
      setDbManagers(prev => prev.map(m => m.id === managerId ? { ...m, isConfirmed: true } : m));
    } else {
      showToast(`가입 승인 실패: ${res.error}`, 'error');
    }
  };

  const handleDeleteManager = async (managerId: string, managerName: string) => {
    if (!window.confirm(`${managerName} 매니저를 삭제하시겠습니까?`)) return;

    const res = await deleteManagerInSupabase(managerId);
    if (res.success) {
      showToast(`${managerName} 매니저 정보가 삭제되었습니다.`, 'info');
      setDbManagers(prev => prev.filter(m => m.id !== managerId));
    } else {
      showToast(`매니저 삭제 실패: ${res.error}`, 'error');
    }
  };

  const formatKoreanDateTime = (isoString: string) => {
    if (!isoString) return '-';
    const date = new Date(isoString);
    const year = date.getFullYear();
    const month = date.getMonth() + 1;
    const day = date.getDate();
    let hours = date.getHours();
    const minutes = String(date.getMinutes()).padStart(2, '0');
    const ampm = hours >= 12 ? '오후' : '오전';
    hours = hours % 12 || 12;
    return `${year}년 ${month}월 ${day}일 ${ampm} ${hours}:${minutes}`;
  };

  // Listen to Supabase Auth state changes and check session on mount
  useEffect(() => {
    async function checkUserSession() {
      // 팀 목록은 세션 확인을 막지 않도록 백그라운드로 불러옵니다.
      fetchTeamsFromSupabase()
        .then(teamsList => {
          if (teamsList && teamsList.length > 0) {
            setDbTeams(teamsList);
          }
        })
        .catch(err => console.error('Fetch teams early error:', err));

      // Check if client is accessing via consent URL
      const params = new URLSearchParams(window.location.search);
      const viewParam = params.get('view') || params.get('v');
      const tokenParam = params.get('token') || params.get('id');

      if (viewParam === 'consent' && tokenParam) {
        setConsentToken(tokenParam);
        setCurrentView('consent');
        setIsSessionChecking(false);
        return;
      }

      if (viewParam === 'contract' && tokenParam) {
        setConsentToken(tokenParam);
        setCurrentView('contract');
        setIsSessionChecking(false);
        return;
      }

      try {
        // 서버가 응답하지 않아도 "보안 인증 세션 확인" 화면에 무한정 멈추지 않도록 시간 제한
        const SESSION_CHECK_TIMEOUT_MS = 20000;
        const { data: { session } } = await withTimeout(supabase.auth.getSession(), SESSION_CHECK_TIMEOUT_MS, '세션 확인');
        if (session && session.user) {
          const { data: managerData, error: managerErr } = await withTimeout(
            supabase
              .from('Manager')
              .select('*')
              .eq('id', session.user.id)
              .single(),
            SESSION_CHECK_TIMEOUT_MS,
            '매니저 정보 확인'
          );

          if (!managerErr && managerData) {
            if (managerData.isConfirmed) {
              const effectiveManager = {
                ...managerData,
                email: session.user.email
              };

              setIsLoggedIn(true);
              setCurrentManager(effectiveManager);
            } else {
              showToast('가입 승인 대기 중입니다. 관리자의 승인을 기다려주세요.', 'error');
              await supabase.auth.signOut();
              setIsLoggedIn(false);
              setCurrentManager(null);
            }
          } else {
            showToast('등록되지 않은 관리자 계정입니다.', 'error');
            await supabase.auth.signOut();
            setIsLoggedIn(false);
            setCurrentManager(null);
          }
        } else {
          setIsLoggedIn(false);
        }
      } catch (err) {
        console.error('Session check error:', err);
        if (err instanceof TimeoutError) {
          showToast('서버 응답이 지연되고 있습니다. 잠시 후 새로고침하거나 다시 로그인해 주세요.', 'error');
        }
      } finally {
        setIsSessionChecking(false);
      }
    }

    checkUserSession();

    const { data: { subscription } } = supabase.auth.onAuthStateChange(async (event, session) => {
      if (event === 'SIGNED_IN' && session && session.user) {
        const { data: managerData } = await supabase
          .from('Manager')
          .select('*')
          .eq('id', session.user.id)
          .single();

        if (managerData) {
          if (managerData.isConfirmed) {
            const effectiveManager = {
              ...managerData,
              email: session.user.email
            };

            setIsLoggedIn(true);
            setCurrentManager(effectiveManager);
          } else {
            showToast('가입 승인 대기 중입니다. 관리자의 승인을 기다려주세요.', 'error');
            await supabase.auth.signOut();
            setIsLoggedIn(false);
          }
        }
      } else if (event === 'SIGNED_OUT') {
        setIsLoggedIn(false);
        // 공용 PC 대비: 로그아웃 시 PC에 저장된 고객 목록·수정 기록 삭제
        clearLocalEdits();
        clearClientListCache();
      }
    });

    return () => {
      subscription.unsubscribe();
    };
  }, []);

  // Load Supabase data progressively: 첫 페이지 즉시 표시 → 나머지 페이지 도착 순서대로 누적 (dynamic staff mapping)
  useEffect(() => {
    if (!isLoggedIn) return;
    let cancelled = false;
    async function loadSupabaseData() {
      try {
        const [teams, mgrs] = await Promise.all([fetchTeamsFromSupabase(), fetchManagersFromSupabase(), loadLocalEdits()]);
        if (cancelled) return;
        setDbTeams(teams);
        setDbManagers(mgrs);

        const mgrMap = new Map((mgrs || []).map((m: any) => [m.id, m.name ? m.name.trim() : '']));
        const mgrTeamMap = new Map((mgrs || []).map((m: any) => [m.id, m.teamId]));
        const teamMap = new Map((teams || []).map((t: any) => [t.id, t.name ? t.name.trim() : '']));

        const mapClient = (c: any, idx: number): Customer => {
            const registeredDate = c.createdAt
              ? new Date(c.createdAt).toLocaleDateString('ko-KR', { year: '2-digit', month: 'numeric', day: 'numeric' })
              : '26. 7. 15.';

            const parseDate = (val: any) => {
              if (!val || val === '-' || val === '') return '-';
              const s = String(val);
              if (s.includes('T')) return s.split('T')[0];
              return s;
            };

            const resolvedTeamId = c.teamId || (c.managerId ? mgrTeamMap.get(c.managerId) : null);
            const resolvedTeamName = (resolvedTeamId ? teamMap.get(resolvedTeamId) : '') || '';
            const cleanTeamName = resolvedTeamName.replace(/팀$/, '').trim();
            const nat = (c.country && c.country.trim() !== '')
              ? c.country
              : (cleanTeamName !== '관리자' && cleanTeamName !== '' ? cleanTeamName : '인도네시아');
            const resolvedMgr = (c.managerId ? mgrMap.get(c.managerId) : '') || c.managerName || '관리자';

            return {
              id: c.serial || (25000 + idx),
              uuid: c.id,
              managerId: c.managerId,
              registeredDate,
              nationality: nat,
              name: c.name || '미상',
              birthDate: c.regNum || '-',
              visa: c.visa || 'E9',
              companyName: c.company || c.companyName || c.workPlace || (Array.isArray(c.years) && c.years[0]?.workPlace) || '-',
              refundStatus: normalizeRefundStatus(c.paybackProgress || c.status || c.refundStatus || '◎경정상담중'),
              submissionStatus: c.taxReductionProgress || c.taxReductionSubmissionStatus || c.taxReductionStatus || c.deductionStatus || c.submissionStatus || '-',
              monthlyRent: (c.isMonthlyTenant || c.isMonthlyRent === true || c.isMonthlyRent === '가' || c.isMonthlyRent === '예') ? '예' : '아니오',
              claimDate: parseDate(c.rectificationRequestDate || c.claimDate || c.rectificationDate),
              additionalApplyDate: parseDate(c.additionalApplyDate),
              additionalPerformance: c.fee_performance || 0,
              managerCountry: (cleanTeamName && cleanTeamName !== '관리자' && cleanTeamName !== '') ? cleanTeamName : nat,
              managerName: resolvedMgr,
              phone: c.phone || '',
              consentStatus: c.consentStatus || '대기',
              arcImageUrl: c.arcImageUrl || '',
              signatureImageUrl: c.signatureImageUrl || '',
              visaExpireDate: c.visaExpireDate || '',
              isNextYearApply: c.isNextYearApply || false
            };
        };

        // 캐시가 있으면 즉시 표시 후 변경분만 반영, 없으면 페이지 도착 순서대로 표시 (clientListSync 참고)
        // 받은 목록보다 나중에 이 PC에서 바꾼 고객은 바꾼 값을 유지 (clientListLocalEdits 참고)
        const result = await syncClientList((rows, snapshotAt) => {
          setCustomers(applyLocalEdits(rows.map((c: any, i: number) => mapClient(c, i)), snapshotAt));
        }, () => cancelled);

        if (!cancelled && result.missingCount > 0) {
          showToast(`서버 응답 지연으로 고객 약 ${result.missingCount.toLocaleString()}명을 불러오지 못했습니다. 새로고침해 주세요.`, 'error');
        } else if (!cancelled && result.deltaFailed) {
          showToast('저장된 고객 목록을 표시 중입니다. 최신 변경사항은 새로고침 후 반영됩니다.', 'info');
        }
      } catch (e) {
        console.warn('Supabase fetch catch:', e);
      }
    }
    loadSupabaseData();
    return () => {
      cancelled = true;
    };
  }, [isLoggedIn]);

  // Sync URL path country code to pathCountry state dynamically
  useEffect(() => {
    if (isSuperAdmin) {
      setPathCountry('ALL');
      return;
    }
    const resolvedCountry = getCountryFromPath(dbTeams);
    const targetCountry = resolvedCountry || 'ALL';
    setPathCountry(prev => (prev === targetCountry ? prev : targetCountry));
  }, [dbTeams, isSuperAdmin]);

  // SmeModal States for company details

  // New Customer detail data (matching the complex form layout from the screenshot)
  const [regForm, setRegForm] = useState({
    companyAddress: '',
    companyPhone: '',
    companyIndustry: '',
    clientId: '',
    serial: 0,
    // Basic Details
    name: '',
    foreignerNumber: '',
    nationality: '미얀마',
    managerId: currentManager?.id || null,
    managerName: currentManager?.name || '관리자',
    telecom: 'SKT',
    phone: '',
    visaType: 'E10',
    residentAddress: '',
    visaExpiry: '',
    isMonthlyRent: '부',
    landlordName: '',
    landlordRegNum: '',
    rentHousingType: '오피스텔',
    rentHousingSize: '',
    rentContractor: '본인',
    rentHouseholder: '세대주',
    rentAllHouseholdsNoHouse: '부',
    monthlyRentFee: '',
    rentLeaseStart: '',
    rentLeaseEnd: '',
    rentContractDocFile: null as File | null,
    rentContractDocUrl: '',
    rentReceiptDocFile: null as File | null,
    rentReceiptDocUrl: '',
    refundBankName: 'KB국민은행',
    refundBank: '',
    refundStatus: '대기',
    residentRegisterAddress: '',
    deductionSubmissionStatus: '◎제출이력없음',
    deductionApplyPeriod: '',
    deductionSentDate: '',
    claimRequestDate: '',
    claimCompleteDate: '',
    additionalApplyPerformance: '',
    feePaymentStatus: '후불 22%',
    taxReductionApplyDateStart: '',
    taxReductionApplyDateEnd: '',
    isNextYearApply: false,

    // Yearly calculations: 2021 ~ 2025
    years: [
      { id: 'temp_2021', year: '2021', active: false, workPeriod: '', workPlace: '', businessNumber: '', birthDate: '', salaryTotal: '0', taxBase: '0', childReduction: '0', childDeduction: '0', decisionTax: '0', localTax: '0', taxRefundTotal: '0', childReductionApply: '90%', childReductionApplyAmt: '0', childDeductionApplyAmt: '0', decisionTaxApplyAmt: '0', localTaxApplyAmt: '0', decisionTaxRefundAmt: '0', refundExpectNational: '0', refundExpectLocal: '0', courtFee: '0', expectedFeeAmt: '0' },
      { id: 'temp_2022', year: '2022', active: false, workPeriod: '', workPlace: '', businessNumber: '', birthDate: '', salaryTotal: '0', taxBase: '0', childReduction: '0', childDeduction: '0', decisionTax: '0', localTax: '0', taxRefundTotal: '0', childReductionApply: '90%', childReductionApplyAmt: '0', childDeductionApplyAmt: '0', decisionTaxApplyAmt: '0', localTaxApplyAmt: '0', decisionTaxRefundAmt: '0', refundExpectNational: '0', refundExpectLocal: '0', courtFee: '0', expectedFeeAmt: '0' },
      { id: 'temp_2023', year: '2023', active: false, workPeriod: '', workPlace: '', businessNumber: '', birthDate: '', salaryTotal: '0', taxBase: '0', childReduction: '0', childDeduction: '0', decisionTax: '0', localTax: '0', taxRefundTotal: '0', childReductionApply: '90%', childReductionApplyAmt: '0', childDeductionApplyAmt: '0', decisionTaxApplyAmt: '0', localTaxApplyAmt: '0', decisionTaxRefundAmt: '0', refundExpectNational: '0', refundExpectLocal: '0', courtFee: '0', expectedFeeAmt: '0' },
      { id: 'temp_2024', year: '2024', active: false, workPeriod: '', workPlace: '', businessNumber: '', birthDate: '', salaryTotal: '0', taxBase: '0', childReduction: '0', childDeduction: '0', decisionTax: '0', localTax: '0', taxRefundTotal: '0', childReductionApply: '90%', childReductionApplyAmt: '0', childDeductionApplyAmt: '0', decisionTaxApplyAmt: '0', localTaxApplyAmt: '0', decisionTaxRefundAmt: '0', refundExpectNational: '0', refundExpectLocal: '0', courtFee: '0', expectedFeeAmt: '0' },
      { id: 'temp_2025', year: '2025', active: false, workPeriod: '', workPlace: '', businessNumber: '', birthDate: '', salaryTotal: '0', taxBase: '0', childReduction: '0', childDeduction: '0', decisionTax: '0', localTax: '0', taxRefundTotal: '0', childReductionApply: '90%', childReductionApplyAmt: '0', childDeductionApplyAmt: '0', decisionTaxApplyAmt: '0', localTaxApplyAmt: '0', decisionTaxRefundAmt: '0', refundExpectNational: '0', refundExpectLocal: '0', courtFee: '0', expectedFeeAmt: '0' },
    ] as any[],
    deletedYearIds: [] as any[],

    // Customer Consultation Information
    snsName: '',
    snsAddress: '',
    hometaxId: '',
    hometaxPw: '',
    customerGrade: '',
    greenContractDate: '',
    consultMemo: '',
    refundPerformance: '0',
    refundPerformanceDate: '',
    feeReceivedPerformance: '0',
    feeReceivedDate: '',

    // Dependents & Tax Deduction Settings
    dependentsCount: 0,
    seniorCount: 0,
    disabledCount: 0,
    childCount: 0,
    familyDocUrl: [] as string[],
    remittanceDocUrl: [] as string[],
    familyDocFile: [] as File[],
    remittanceDocFile: [] as File[],

    // 3.3% Freelancer Income Years
    freelancerYears: {
      '2021': { active: false, isFileUploaded: false, pdfFile: null as File | null, workPlace: '', businessNumber: '', totalIncome: '0', withholdingTax3: '0', localTax03: '0', totalWithholding33: '0', refundExpectNational: '0', refundExpectLocal: '0', courtFee: '0', expectedFeeAmt: '0' },
      '2022': { active: false, isFileUploaded: false, pdfFile: null as File | null, workPlace: '', businessNumber: '', totalIncome: '0', withholdingTax3: '0', localTax03: '0', totalWithholding33: '0', refundExpectNational: '0', refundExpectLocal: '0', courtFee: '0', expectedFeeAmt: '0' },
      '2023': { active: false, isFileUploaded: false, pdfFile: null as File | null, workPlace: '', businessNumber: '', totalIncome: '0', withholdingTax3: '0', localTax03: '0', totalWithholding33: '0', refundExpectNational: '0', refundExpectLocal: '0', courtFee: '0', expectedFeeAmt: '0' },
      '2024': { active: false, isFileUploaded: false, pdfFile: null as File | null, workPlace: '', businessNumber: '', totalIncome: '0', withholdingTax3: '0', localTax03: '0', totalWithholding33: '0', refundExpectNational: '0', refundExpectLocal: '0', courtFee: '0', expectedFeeAmt: '0' },
      '2025': { active: false, isFileUploaded: false, pdfFile: null as File | null, workPlace: '', businessNumber: '', totalIncome: '0', withholdingTax3: '0', localTax03: '0', totalWithholding33: '0', refundExpectNational: '0', refundExpectLocal: '0', courtFee: '0', expectedFeeAmt: '0' }
    } as Record<string, any>,
    consentStatus: '대기',
    arcImageUrl: '',
    signatureImageUrl: ''
  });

  // Dynamic Years for Settlement
  const [targetYears, setTargetYears] = useState<string[]>(['2021', '2022', '2023', '2024', '2025']);
  const [selectedFeeRate, setSelectedFeeRate] = useState<number>(22);
  const [invoiceLanguage, setInvoiceLanguage] = useState<string>('한국어');
  const [contractLanguage, setContractLanguage] = useState<string>('한국어');

  useEffect(() => {
    // Invoice Language Auto-Mapping
    if (regForm.nationality === '베트남') setInvoiceLanguage('베트남어');
    else if (regForm.nationality === '인도네시아') setInvoiceLanguage('인도네시아어');
    else if (regForm.nationality === '몽골') setInvoiceLanguage('몽골어');
    else if (regForm.nationality === '미얀마') setInvoiceLanguage('미얀마어');
    else if (regForm.nationality === '캄보디아') setInvoiceLanguage('캄보디아어');
    else if (regForm.nationality === '네팔') setInvoiceLanguage('네팔어');
    else if (regForm.nationality === '방글라데시') setInvoiceLanguage('방글라데시어');
    else if (regForm.nationality === '우즈베키스탄') setInvoiceLanguage('우즈베크어');
    else if (regForm.nationality === '파키스탄') setInvoiceLanguage('파키스탄어');
    else if (regForm.nationality === '태국') setInvoiceLanguage('태국어');
    else if (regForm.nationality === '필리핀') setInvoiceLanguage('필리핀어');
    else if (regForm.nationality === '스리랑카') setInvoiceLanguage('스리랑카어');
    else setInvoiceLanguage('한국어');

    // Contract Language Auto-Mapping (Prioritize Manager Country, fallback to Customer Nationality)
    const managerOrCustCountry = (currentManagerCountry && currentManagerCountry !== 'ALL')
      ? currentManagerCountry
      : regForm.nationality;

    if (managerOrCustCountry === '베트남') setContractLanguage('베트남어');
    else if (managerOrCustCountry === '인도네시아') setContractLanguage('인도네시아어');
    else if (managerOrCustCountry === '몽골') setContractLanguage('몽골어');
    else if (managerOrCustCountry === '미얀마') setContractLanguage('미얀마어');
    else if (managerOrCustCountry === '캄보디아') setContractLanguage('캄보디아어');
    else if (managerOrCustCountry === '네팔') setContractLanguage('네팔어');
    else if (managerOrCustCountry === '방글라데시') setContractLanguage('방글라데시어');
    else if (managerOrCustCountry === '우즈베키스탄') setContractLanguage('우즈베크어');
    else if (managerOrCustCountry === '파키스탄') setContractLanguage('파키스탄어');
    else if (managerOrCustCountry === '태국') setContractLanguage('태국어');
    else if (managerOrCustCountry === '필리핀') setContractLanguage('필리핀어');
    else if (managerOrCustCountry === '스리랑카') setContractLanguage('스리랑카어');
    else setContractLanguage((currentManagerCountry && currentManagerCountry !== 'ALL') ? '영어' : '한국어');
  }, [regForm.nationality, currentManagerCountry]);

  // Synchronize fee rate when feePaymentStatus changes
  useEffect(() => {
    const status = regForm.feePaymentStatus || '후불 22%';
    if (status.includes('선불') && status.includes('후불')) {
      const match = status.replace(/\s/g, '').match(/선불(\d+)%?,후불(\d+)%?/);
      if (match) {
        setSelectedFeeRate(Number(match[1]) + Number(match[2]));
      } else {
        setSelectedFeeRate(20);
      }
    } else if (status.includes('선불')) {
      const match = status.match(/(\d+)/);
      if (match) {
        setSelectedFeeRate(Number(match[1]));
      } else {
        setSelectedFeeRate(17);
      }
    } else {
      const match = status.match(/(\d+)/);
      if (match) {
        setSelectedFeeRate(Number(match[1]));
      } else {
        setSelectedFeeRate(22);
      }
    }
  }, [regForm.feePaymentStatus]);

  const onChangeRentInfo = (key: string, value: any) => {
    setRegForm((prev: any) => ({
      ...prev,
      [key]: value
    }));
  };

  const onChangeRentFile = (key: string, file: File | null) => {
    setRegForm((prev: any) => ({
      ...prev,
      [key]: file
    }));
  };

  // Real-time Youth Tax Reduction Calculation
  const youthTaxReductionInfo = useMemo(() => {
    const rrn = regForm.foreignerNumber ? regForm.foreignerNumber.replace(/-/g, '').trim() : '';
    const actualEmpDateStr = regForm.residentAddress ? regForm.residentAddress.trim() : '';

    const periods = (regForm.years || [])
      .map((y: any) => y.workPeriod)
      .filter((wp: string) => wp && wp.includes('~'))
      .map((wp: string) => wp.split('~')[0].trim())
      .filter((d: string) => /^\d{4}-\d{2}-\d{2}$/.test(d))
      .sort();

    const hasEmpDate = Boolean(actualEmpDateStr || periods.length > 0);
    const today = new Date();
    const todayStr = `${today.getFullYear()}-${String(today.getMonth() + 1).padStart(2, '0')}-${String(today.getDate()).padStart(2, '0')}`;
    const employmentDateStr = actualEmpDateStr || (periods.length > 0 ? periods[0] : todayStr);

    let eligibleBirthRangeStr = '';
    let birthDateFormatted = '';
    let age = null;
    let isEligible = false;
    let hasRrn = false;

    // Calculate Eligible Birth Range
    if (employmentDateStr) {
      const empParts = employmentDateStr.split('-');
      if (empParts.length === 3) {
        const empYear = parseInt(empParts[0], 10);
        const empMonth = parseInt(empParts[1], 10);
        const empDay = parseInt(empParts[2], 10);

        const earliestBirthDate = new Date(empYear - 35, empMonth - 1, empDay + 1);
        const latestBirthDate = new Date(empYear - 15, empMonth - 1, empDay);

        const formatRangeDate = (d: Date) => {
          const y = d.getFullYear();
          const m = String(d.getMonth() + 1).padStart(2, '0');
          const day = String(d.getDate()).padStart(2, '0');
          return `${y}년 ${m}월 ${day}일`;
        };
        eligibleBirthRangeStr = `${formatRangeDate(earliestBirthDate)} ~ ${formatRangeDate(latestBirthDate)}`;

        if (rrn && rrn.length >= 7) {
          const yy = rrn.substring(0, 2);
          const mm = rrn.substring(2, 4);
          const dd = rrn.substring(4, 6);
          const genderDigit = rrn.charAt(6);

          let century = '19';
          if (genderDigit === '1' || genderDigit === '2' || genderDigit === '5' || genderDigit === '6') {
            century = '19';
          } else if (genderDigit === '3' || genderDigit === '4' || genderDigit === '7' || genderDigit === '8') {
            century = '20';
          } else if (genderDigit === '9' || genderDigit === '0') {
            century = '18';
          } else {
            century = Number(yy) > 26 ? '19' : '20';
          }

          const birthYear = parseInt(`${century}${yy}`, 10);
          const birthMonth = parseInt(mm, 10);
          const birthDay = parseInt(dd, 10);

          birthDateFormatted = `${birthYear}년 ${mm}월 ${dd}일`;
          hasRrn = true;

          age = empYear - birthYear;
          if (empMonth < birthMonth || (empMonth === birthMonth && empDay < birthDay)) {
            age--;
          }

          isEligible = age >= 15 && age <= 34;
        }
      }
    }

    return {
      hasEmpDate,
      hasRrn,
      birthDateStr: birthDateFormatted,
      ageAtEmployment: age,
      isEligible,
      eligibleBirthRangeStr
    };
  }, [regForm.foreignerNumber, regForm.residentAddress, regForm.years]);

  // Automatically recalculate yearly tax data when foreigner number, employment date, fee rate, or monthly rent details change
  useEffect(() => {
    setRegForm(prev => {
      let changed = false;
      const updatedYears = (prev.years || []).map(yrData => {
        if (yrData && (yrData.active || yrData.isFileUploaded)) {
          const recalculated = recalculateYearData(
            yrData,
            prev.dependentsCount,
            prev.seniorCount,
            prev.disabledCount,
            prev.childCount,
            selectedFeeRate,
            prev.foreignerNumber,
            prev.residentAddress,
            prev
          );

          if (JSON.stringify(recalculated) !== JSON.stringify(yrData)) {
            changed = true;
            return recalculated;
          }
        }
        return yrData;
      });

      if (changed) {
        return {
          ...prev,
          years: updatedYears
        };
      }
      return prev;
    });
  }, [
    regForm.foreignerNumber,
    regForm.residentAddress,
    selectedFeeRate,
    regForm.isMonthlyRent,
    regForm.rentAllHouseholdsNoHouse,
    regForm.monthlyRentFee
  ]);

  // 취업일 입력 시 비어 있는 "기존 감면명세서 적용기간"을 자동으로 채움 (시작=취업일, 종료=5년 뒤 취업월 말일)
  useAutoReductionPeriod(regForm.residentAddress, setRegForm);

  // Redirect regular managers away from dashboard if they somehow access it
  useEffect(() => {
    if (currentView === 'dashboard' && currentManager?.email !== 'admin@novel.com') {
      setCurrentView('customer');
    }
  }, [currentView, currentManager]);

  const handleResetAll = (forceClean: boolean = false): boolean => {
    // 폼에 입력 내용이 있거나 기존 고객이 로드된 상태인 경우 경고창 띄우기
    if (!forceClean) {
      const hasData = regForm.clientId || regForm.name || regForm.foreignerNumber || regForm.phone;
      if (hasData) {
        const confirmReset = window.confirm(
          '⚠️ 신규 고객 등록 화면으로 이동하시겠습니까?\n현재 화면의 내용이 초기화되고 깨끗한 신규 등록 화면이 열립니다.'
        );
        if (!confirmReset) return false;
      }
    }

    const defaultNationality = (currentManagerCountry && currentManagerCountry !== 'ALL')
      ? currentManagerCountry
      : '미얀마';

    setRegForm({
      clientId: '',
      serial: 0,
      name: '',
      foreignerNumber: '',
      nationality: defaultNationality,
      companyAddress: '',
      companyPhone: '',
      companyIndustry: '',
      managerId: currentManager?.id || null,
      managerName: currentManager?.name || '관리자',
      telecom: 'SKT',
      phone: '',
      visaType: 'E10',
      residentAddress: '',
      visaExpiry: '',
      isMonthlyRent: '부',
      landlordName: '',
      landlordRegNum: '',
      rentHousingType: '오피스텔',
      rentHousingSize: '',
      rentContractor: '본인',
      rentHouseholder: '세대주',
      rentAllHouseholdsNoHouse: '부',
      monthlyRentFee: '',
      rentLeaseStart: '',
      rentLeaseEnd: '',
      rentContractDocFile: null as File | null,
      rentContractDocUrl: '',
      rentReceiptDocFile: null as File | null,
      rentReceiptDocUrl: '',
      refundBankName: 'KB국민은행',
      refundBank: '',
      refundStatus: '대기',
      residentRegisterAddress: '',
      deductionSubmissionStatus: '◎제출이력없음',
      deductionApplyPeriod: '',
      deductionSentDate: '',
      claimRequestDate: '',
      claimCompleteDate: '',
      additionalApplyPerformance: '',
      feePaymentStatus: '후불 22%',
      taxReductionApplyDateStart: '',
      taxReductionApplyDateEnd: '',
      isNextYearApply: false,

      years: [
        { id: 'temp_2021', year: '2021', active: false, workPeriod: '', workPlace: '', businessNumber: '', birthDate: '', salaryTotal: '0', taxBase: '0', childReduction: '0', childDeduction: '0', decisionTax: '0', localTax: '0', taxRefundTotal: '0', childReductionApply: '90%', childReductionApplyAmt: '0', childDeductionApplyAmt: '0', decisionTaxApplyAmt: '0', localTaxApplyAmt: '0', decisionTaxRefundAmt: '0', refundExpectNational: '0', refundExpectLocal: '0', courtFee: '0', expectedFeeAmt: '0' },
        { id: 'temp_2022', year: '2022', active: false, workPeriod: '', workPlace: '', businessNumber: '', birthDate: '', salaryTotal: '0', taxBase: '0', childReduction: '0', childDeduction: '0', decisionTax: '0', localTax: '0', taxRefundTotal: '0', childReductionApply: '90%', childReductionApplyAmt: '0', childDeductionApplyAmt: '0', decisionTaxApplyAmt: '0', localTaxApplyAmt: '0', decisionTaxRefundAmt: '0', refundExpectNational: '0', refundExpectLocal: '0', courtFee: '0', expectedFeeAmt: '0' },
        { id: 'temp_2023', year: '2023', active: false, workPeriod: '', workPlace: '', businessNumber: '', birthDate: '', salaryTotal: '0', taxBase: '0', childReduction: '0', childDeduction: '0', decisionTax: '0', localTax: '0', taxRefundTotal: '0', childReductionApply: '90%', childReductionApplyAmt: '0', childDeductionApplyAmt: '0', decisionTaxApplyAmt: '0', localTaxApplyAmt: '0', decisionTaxRefundAmt: '0', refundExpectNational: '0', refundExpectLocal: '0', courtFee: '0', expectedFeeAmt: '0' },
        { id: 'temp_2024', year: '2024', active: false, workPeriod: '', workPlace: '', businessNumber: '', birthDate: '', salaryTotal: '0', taxBase: '0', childReduction: '0', childDeduction: '0', decisionTax: '0', localTax: '0', taxRefundTotal: '0', childReductionApply: '90%', childReductionApplyAmt: '0', childDeductionApplyAmt: '0', decisionTaxApplyAmt: '0', localTaxApplyAmt: '0', decisionTaxRefundAmt: '0', refundExpectNational: '0', refundExpectLocal: '0', courtFee: '0', expectedFeeAmt: '0' },
        { id: 'temp_2025', year: '2025', active: false, workPeriod: '', workPlace: '', businessNumber: '', birthDate: '', salaryTotal: '0', taxBase: '0', childReduction: '0', childDeduction: '0', decisionTax: '0', localTax: '0', taxRefundTotal: '0', childReductionApply: '90%', childReductionApplyAmt: '0', childDeductionApplyAmt: '0', decisionTaxApplyAmt: '0', localTaxApplyAmt: '0', decisionTaxRefundAmt: '0', refundExpectNational: '0', refundExpectLocal: '0', courtFee: '0', expectedFeeAmt: '0' },
      ],
      deletedYearIds: [],

      snsName: '',
      snsAddress: '',
      hometaxId: '',
      hometaxPw: '',
      customerGrade: '',
      greenContractDate: '',
      consultMemo: '',
      refundPerformance: '0',
      refundPerformanceDate: '',
      feeReceivedPerformance: '0',
      feeReceivedDate: '',
      dependentsCount: 0,
      seniorCount: 0,
      disabledCount: 0,
      childCount: 0,
      familyDocUrl: [],
      remittanceDocUrl: [],
      familyDocFile: [],
      remittanceDocFile: [],
      freelancerYears: {
        '2021': { active: false, isFileUploaded: false, pdfFile: null, workPlace: '', businessNumber: '', totalIncome: '0', withholdingTax3: '0', localTax03: '0', totalWithholding33: '0', refundExpectNational: '0', refundExpectLocal: '0', courtFee: '0', expectedFeeAmt: '0' },
        '2022': { active: false, isFileUploaded: false, pdfFile: null, workPlace: '', businessNumber: '', totalIncome: '0', withholdingTax3: '0', localTax03: '0', totalWithholding33: '0', refundExpectNational: '0', refundExpectLocal: '0', courtFee: '0', expectedFeeAmt: '0' },
        '2023': { active: false, isFileUploaded: false, pdfFile: null, workPlace: '', businessNumber: '', totalIncome: '0', withholdingTax3: '0', localTax03: '0', totalWithholding33: '0', refundExpectNational: '0', refundExpectLocal: '0', courtFee: '0', expectedFeeAmt: '0' },
        '2024': { active: false, isFileUploaded: false, pdfFile: null, workPlace: '', businessNumber: '', totalIncome: '0', withholdingTax3: '0', localTax03: '0', totalWithholding33: '0', refundExpectNational: '0', refundExpectLocal: '0', courtFee: '0', expectedFeeAmt: '0' },
        '2025': { active: false, isFileUploaded: false, pdfFile: null, workPlace: '', businessNumber: '', totalIncome: '0', withholdingTax3: '0', localTax03: '0', totalWithholding33: '0', refundExpectNational: '0', refundExpectLocal: '0', courtFee: '0', expectedFeeAmt: '0' }
      },
      consentStatus: '대기',
      arcImageUrl: '',
      signatureImageUrl: ''
    });
    setConsultMemos([]);
    setTargetYears(['2021', '2022', '2023', '2024', '2025']);
    showToast('고객 등록 정보 및 정산 데이터가 전체 초기화되었습니다.', 'info');
    return true;
  };

  /**
   * 🛡️ [신규 고객 등록 전용 안전 핸들러]
   * 사용자가 취소를 누르면 화면을 절대 이동하지 않고,
   * 확인 시에는 이전 고객의 모든 잔여 데이터(clientId, serial, 메모 등)를 100% 완전 분리 초기화 후 진입합니다.
   */
  const handleOpenNewRegistration = () => {
    const proceed = handleResetAll();
    if (proceed) {
      setCurrentView('registration');
    }
  };

  // Local recalculateYearData function removed; using imported version from taxCalculator.ts

  const updateDependentsCount = (key: 'dependentsCount' | 'seniorCount' | 'disabledCount' | 'childCount', delta: number) => {
    setRegForm(prev => {
      const newDepCount = key === 'dependentsCount' ? Math.max(0, prev.dependentsCount + delta) : prev.dependentsCount;
      const newSenCount = key === 'seniorCount' ? Math.max(0, prev.seniorCount + delta) : prev.seniorCount;
      const newDisCount = key === 'disabledCount' ? Math.max(0, prev.disabledCount + delta) : prev.disabledCount;
      const newChCount = key === 'childCount' ? Math.max(0, prev.childCount + delta) : prev.childCount;

      const updatedYears = (prev.years || []).map(yrData => {
        return recalculateYearData(
          yrData,
          newDepCount,
          newSenCount,
          newDisCount,
          newChCount,
          selectedFeeRate,
          prev.foreignerNumber,
          prev.residentAddress,
          prev
        );
      });

      const updatedFreelancerYears = { ...prev.freelancerYears };
      Object.keys(updatedFreelancerYears).forEach(yr => {
        if (updatedFreelancerYears[yr]?.active) {
          const income = Number(updatedFreelancerYears[yr].totalIncome) || 0;
          const tax3 = Math.round(income * 0.03);
          const tax03 = Math.round(tax3 * 0.1);
          const total33 = tax3 + tax03;
          const feeAmt = Math.round(total33 * (selectedFeeRate / 100));

          updatedFreelancerYears[yr] = {
            ...updatedFreelancerYears[yr],
            refundExpectNational: String(tax3),
            refundExpectLocal: String(tax03),
            courtFee: String(total33),
            expectedFeeAmt: String(feeAmt)
          };
        }
      });

      return {
        ...prev,
        dependentsCount: newDepCount,
        seniorCount: newSenCount,
        disabledCount: newDisCount,
        childCount: newChCount,
        years: updatedYears,
        freelancerYears: updatedFreelancerYears
      };
    });
  };

  const handleFeeRateChange = (rate: number) => {
    setSelectedFeeRate(rate);
    setRegForm(prev => {
      const updatedYears = (prev.years || []).map(yrData => {
        return recalculateYearData(
          yrData,
          prev.dependentsCount,
          prev.seniorCount,
          prev.disabledCount,
          prev.childCount,
          rate,
          prev.foreignerNumber,
          prev.residentAddress,
          prev
        );
      });
      return { 
        ...prev, 
        feeRate: rate,
        feePaymentStatus: prev.feePaymentStatus && prev.feePaymentStatus.includes('선불') && prev.feePaymentStatus.includes('후불')
          ? prev.feePaymentStatus
          : `후불 ${rate}%`,
        years: updatedYears 
      };
    });
  };

  const getCombinedRefund = (yr: string) => {
    return calculateCombinedRefund(regForm, yr, selectedFeeRate);
  };

  const handleAddYear = () => {
    const rawYear = prompt('추가할 정산 연도를 입력해주세요 (예: 2024):');
    if (!rawYear) return;
    const cleanYear = rawYear.trim();
    if (!/^\d{4}$/.test(cleanYear)) {
      alert('올바른 4자리 연도를 입력해주세요 (예: 2026).');
      return;
    }

    setRegForm(prev => {
      const newId = 'temp_' + Date.now();
      const newYearObj = {
        id: newId,
        year: cleanYear,
        active: false,
        workPeriod: '',
        workPlace: '',
        businessNumber: '',
        birthDate: '',
        salaryTotal: '0',
        taxBase: '0',
        childReduction: '0',
        childDeduction: '0',
        decisionTax: '0',
        localTax: '0',
        taxRefundTotal: '0',
        childReductionApply: '90%',
        childReductionApplyAmt: '0',
        childDeductionApplyAmt: '0',
        decisionTaxApplyAmt: '0',
        localTaxApplyAmt: '0',
        decisionTaxRefundAmt: '0',
        refundExpectNational: '0',
        refundExpectLocal: '0',
        courtFee: '0',
        expectedFeeAmt: '0'
      };
      const updatedYears = [...(prev.years || []), newYearObj].sort((a, b) => {
        const yrA = Number(a.year) || 0;
        const yrB = Number(b.year) || 0;
        if (yrA !== yrB) return yrA - yrB;
        const dateA = a.workPeriod?.split('~')[0]?.trim() || '';
        const dateB = b.workPeriod?.split('~')[0]?.trim() || '';
        return dateA.localeCompare(dateB);
      });
      return { ...prev, years: updatedYears };
    });
    showToast(`${cleanYear}년도가 정산 연도에 추가되었습니다.`, 'success');
  };

  const handleRemoveYear = (idToRemove: string, yearLabel: string) => {
    if (window.confirm(`정말 ${yearLabel}의 근로소득 정보를 삭제하시겠습니까?`)) {
      setRegForm(prev => {
        const itemToRemove = (prev.years || []).find((y: any) => y.id === idToRemove);
        const updatedDeletedIds = [...(prev.deletedYearIds || [])];
        if (itemToRemove && itemToRemove.id && !String(itemToRemove.id).startsWith('temp_')) {
          updatedDeletedIds.push(itemToRemove.id);
        }
        const updatedYears = (prev.years || []).filter((y: any) => y.id !== idToRemove);
        return {
          ...prev,
          years: updatedYears,
          deletedYearIds: updatedDeletedIds
        };
      });
      showToast(`${yearLabel} 데이터가 삭제되었습니다. 고객 업데이트 시 영구 적용됩니다.`, 'info');
    }
  };

  const handleRemoveFreelancerYear = (yr: string) => {
    if (window.confirm(`정말 ${yr}년도의 3.3% 사업소득 정보를 삭제하시겠습니까?`)) {
      setRegForm((prev: any) => {
        const updatedFreelancerYears = { ...prev.freelancerYears };
        if (updatedFreelancerYears[yr]) {
          updatedFreelancerYears[yr] = {
            ...updatedFreelancerYears[yr],
            active: false,
            totalIncome: '0',
            withholdingTax3: '0',
            localTax03: '0',
            totalWithholding33: '0',
            refundExpectNational: '0',
            refundExpectLocal: '0',
            courtFee: '0',
            expectedFeeAmt: '0',
            workPlace: '',
            businessNumber: ''
          };
        }
        return {
          ...prev,
          freelancerYears: updatedFreelancerYears
        };
      });
      showToast(`${yr}년도 3.3% 사업소득 데이터가 삭제되었습니다. 고객 업데이트 시 영구 적용됩니다.`, 'info');
    }
  };



  // Options List
  const nationalities = [
    '네팔',
    '캄보디아',
    '인도네시아',
    '베트남',
    '태국',
    '미얀마',
    '필리핀',
    '스리랑카',
    '방글라데시',
    '우즈베키스탄',
    '파키스탄',
    '몽골',
    '키르기스스탄',
    '고려인',
    '카자흐스탄',
    '중국',
    '한국',
    '기타국가'
  ];
  const refundStatuses = [...REFUND_STATUSES];
  const visaTypes = [
    'F1',
    'F2',
    'F3',
    'F4',
    'F5',
    'F6',
    'E7',
    'E9',
    'E10',
    'D10',
    'H2',
    '한국국적',
    '기타'
  ];
  const bankList = [
    'KB국민은행',
    'SC제일은행',
    '경남은행',
    '광주은행',
    '기업은행',
    '농협',
    '대구은행',
    '부산은행',
    '산업은행',
    '새마을금고',
    '수협',
    '신한은행',
    '신협',
    '우리은행',
    '우체국',
    '전북은행',
    '축협',
    '카카오',
    '케이뱅크',
    '하나은행',
    '한국씨티은행',
    '토스뱅크'
  ];
  const submissionStatuses = [
    '◎제출이력없음',
    '◎이전회사재출',
    '◎재직회사재출',
    '우편발송',
    '◆팩스발송',
    '◆사진발송',
    '▶명세서 홈텍스반영',
    '♡감면신청서처리',
    '감면명세서 요망',
    '기타'
  ];

  const showToast = (message: string, type: 'success' | 'error' | 'info' = 'success') => {
    setToast({ message, type });
  };

  const {
    handleDownloadPdf,
    handleSingleYearPdfUpload,
    handleFreelancerSingleYearPdfUpload,
    handleReanalyzeYearPdf,
    handleBulkPdfUpload
  } = usePdfHandlers(
    regForm,
    setRegForm,
    selectedFeeRate,
    setTargetYears,
    showToast
  );

  useEffect(() => {
    if (toast) {
      const timer = setTimeout(() => setToast(null), 3000);
      return () => clearTimeout(timer);
    }
  }, [toast]);

  // Sync Manager Countries and save immediately to DB
  const handleInlineManagerChange = async (customerId: number, managerName: string) => {
    const customer = customers.find(c => c.id === customerId);
    const dbMgr = dbManagers.find(m => m.name === managerName);
    const matchedTeam = dbTeams.find(t => t.id === dbMgr?.teamId);
    const matchedCountry = matchedTeam?.name ? matchedTeam.name.replace(/팀$/, '').trim() : (customer ? customer.nationality : '베트남');

    updateCustomersLocally(prev =>
      prev.map(c =>
        c.id === customerId
          ? {
            ...c,
            managerName,
            nationality: matchedCountry,
            managerCountry: matchedCountry
          }
          : c
      )
    );

    const targetId = customer?.uuid || customerId;
    const res = await updateClientManagerInSupabase(targetId, managerName, matchedCountry);
    if (res.success) {
      showToast(`${customer?.name || '고객'}님의 담당자(${managerName})가 DB에 성공적으로 저장되었습니다!`, 'success');
    }
  };

  const handleInlineCountryChange = (customerId: number, nationality: string) => {
    setTempInlineEdits(prev => ({
      ...prev,
      [customerId]: {
        ...prev[customerId],
        nationality
      }
    }));
  };

  const handleSaveRow = async (customerId: number) => {
    const customer = customers.find(c => c.id === customerId);
    if (customer) {
      const edit = tempInlineEdits[customerId] || {};
      const targetCountry = edit.nationality || customer.nationality;
      const targetManager = edit.managerName || customer.managerName;

      showToast(`${customer.name}님의 담당자 정보를 DB에 저장 중입니다...`, 'info');
      const res = await updateClientManagerInSupabase(customer.id, targetManager, targetCountry);
      if (res.success) {
        updateCustomersLocally(prev =>
          prev.map(c =>
            c.id === customerId
              ? {
                ...c,
                nationality: targetCountry,
                managerName: targetManager,
                managerCountry: edit.managerCountry || customer.managerCountry
              }
              : c
          )
        );
        setTempInlineEdits(prev => {
          const next = { ...prev };
          delete next[customerId];
          return next;
        });
        showToast(`${customer.name}님의 담당자(${targetCountry}팀 / ${targetManager})가 DB 및 대시보드에 성공적으로 반영되었습니다!`, 'success');
      } else {
        showToast(`${customer.name}님의 담당자 정보 저장에 실패했습니다: ${res.error || 'Unknown Error'}`, 'error');
      }
    }
  };

  const handleOpenCustomerRegistration = async (customer: Customer) => {
    const loadRequestId = beginCustomerLoad();
    try {
      // 1. Immediately purge old consult memos state AND the unsent memo draft
      //    to prevent the previous customer's memo from leaking into this customer
      setConsultMemos([]);
      setRegForm(prev => ({ ...prev, consultMemo: '' }));

      showToast(`${customer.name || '고객'} 님의 상세 정보를 불러오는 중입니다...`, 'info');

      // 2. Query Client record strictly using UUID / serial direct 1:1 targeting
      let clientRecords: any[] = [];
      const targetCountry = customer.nationality || (currentManagerCountry !== 'ALL' ? currentManagerCountry : null);

      if (customer.uuid) {
        let query = supabase.from('Client').select('*').eq('id', customer.uuid);
        const { data } = await query;
        if (data && data.length > 0) clientRecords = data;
      }

      if (clientRecords.length === 0 && customer.id) {
        let query = supabase.from('Client').select('*').eq('serial', customer.id);
        const { data } = await query;
        if (data && data.length > 0) clientRecords = data;
      }

      if (clientRecords.length === 0 && customer.birthDate) {
        const rawBirth = String(customer.birthDate).trim();
        const cleanBirth = cleanRegNum(customer.birthDate);
        const searchTargets = Array.from(new Set([rawBirth, cleanBirth])).filter(Boolean);

        let query = supabase.from('Client').select('*').in('regNum', searchTargets);
        if (targetCountry) query = query.eq('country', targetCountry);
        const { data } = await query;
        if (data && data.length > 0) {
          const matched = data.filter(c => cleanRegNum(c.regNum) === cleanBirth || c.regNum === rawBirth);
          if (matched.length > 0) clientRecords = matched;
        }
      }

      if (clientRecords.length === 0 && customer.name) {
        let query = supabase.from('Client').select('*').ilike('name', `%${customer.name.trim()}%`);
        if (targetCountry) query = query.eq('country', targetCountry);
        const { data } = await query;
        if (data && data.length > 0) clientRecords = data;
      }

      // Filter clientRecords strictly by country if specified
      if (targetCountry) {
        const countryMatched = clientRecords.filter(c => !c.country || c.country === targetCountry);
        if (countryMatched.length > 0) clientRecords = countryMatched;
      }

      // 그 사이 다른 고객을 열었다면 이 응답은 폐기
      if (!isLatestCustomerLoad(loadRequestId)) return;

      const clientDetails = clientRecords[0] || null;
      // Isolate strictly to the single selected client's UUID to prevent multi-client data leakage
      const targetClientUuid = clientDetails?.id || customer.uuid;
      const clientIds = targetClientUuid ? [targetClientUuid] : [];

      const customerNat = clientDetails?.country || customer.nationality;
      if (!isSuperAdmin && currentManager) {
        const isMyClient = Boolean(
          (clientDetails?.managerId && clientDetails.managerId === currentManager.id) ||
          (clientDetails?.managerName && currentManager.name && clientDetails.managerName.trim() === currentManager.name.trim()) ||
          (customer.managerName && currentManager.name && customer.managerName.trim() === currentManager.name.trim()) ||
          (customer.managerId && customer.managerId === currentManager.id)
        );
        if (!isMyClient && customerNat && currentManagerCountry && currentManagerCountry !== 'ALL' && customerNat !== currentManagerCountry) {
          showToast(`⚠️ 접근 알림: 타 매니저 [${customerNat}팀] 고객입니다.`, 'info');
        }
      }

      let yearRecords: any[] = [];
      if (clientIds.length > 0) {
        const { data: yData } = await supabase
          .from('YearEndData')
          .select('*')
          .in('clientId', clientIds);
        if (yData && yData.length > 0) yearRecords = yData;
      }

      if (!isLatestCustomerLoad(loadRequestId)) return;

      // Fetch ConsultMemo logs strictly for this client's unique UUID
      let consultMemosList: any[] = [];
      if (targetClientUuid) {
        const { data: memoData, error: memoErr } = await supabase
          .from('ConsultMemo')
          .select('*')
          .eq('clientId', targetClientUuid)
          .order('createdAt', { ascending: true });
        if (!memoErr && memoData) {
          consultMemosList = memoData;
        }
      }
      // 메모 조회 이후 화면 반영(setConsultMemos ~ setRegForm)은 동기 구간이므로 여기서 최종 확인
      if (!isLatestCustomerLoad(loadRequestId)) return;
      setConsultMemos(consultMemosList);

      const premappedYears = yearRecords.filter(y => !y.freelancerActive).map(y => {
        const totalSal = y.netSalary || y.netSalaryFromReceipt || y.netSalaryFromAllCompany || 0;
        return {
          id: String(y.id),
          year: String(y.year),
          active: true,
          salaryTotal: totalSal,
          taxBase: y.calculatedTax || 0,
          decisionTax: y.determinedTax || 0,
          localTax: y.localTax || 0,
          childDeduction: y.childDeduction || 0,
          childReductionApply: y.childReductionApply || 'Y',
          childReductionApplyAmt: y.childReductionApplyAmt || 0
        };
      });

      const loadedYearsList: any[] = [];
      const loadedYearsSet = new Set<string>();

      for (const yr of yearRecords) {
        if (yr.freelancerActive) continue; // Skip freelancer-only records for wage table
        const yrKey = String(yr.year);
        loadedYearsSet.add(yrKey);

        const workPeriodStr = (yr.workPeriodStart && yr.workPeriodEnd)
          ? `${yr.workPeriodStart} ~ ${yr.workPeriodEnd}`
          : (yr.workPeriodStart || yr.workPeriodEnd || yr.workPeriod || '');

        const totalSal = yr.netSalary || yr.netSalaryFromReceipt || yr.netSalaryFromAllCompany || 0;
        const calcTax = yr.calculatedTax || 0;
        const smallDed = yr.smallBusinessYouthTaxCredit || yr.smallBusinessDeduction || 0;
        const detTax = yr.determinedTax || yr.determineTax || yr.determinedTaxFromReceipt || 0;
        const locTax = yr.localTax || 0;
        const changedDetTax = yr.changedDeterminedTax || yr.changedDetermineTax || 0;
        const changedLocTax = yr.changedLocalTax || 0;
        const totalRef = yr.totalTaxRefund || yr.determinedTaxRefund || 0;
        const localRef = yr.localTaxRefund || 0;

        const isWageActive = true;
        const rentRefundTotal = yr.rentRefundTotal || 0;
        const rentRefundExpectNational = yr.rentRefundExpectNational || 0;
        const rentRefundExpectLocal = yr.rentRefundExpectLocal || 0;
        const dependentRefundTotal = yr.dependentRefundTotal || 0;

        const rawYrData = {
          id: String(yr.id),
          active: isWageActive,
          isFileUploaded: Boolean(yr.fileURL),
          pdfFile: null,
          fileURL: yr.fileURL || '',
          pdfUrl: yr.fileURL || '',
          year: yrKey,
          workPeriod: workPeriodStr,
          workPlace: yr.companyName || '',
          businessNumber: yr.companyRegNo || yr.companyRegisterNumber || '',
          companyRegNum: yr.companyRegNo || yr.companyRegisterNumber || '',
          birthDate: yr.regNum || customer.birthDate || '',

          salaryTotal: totalSal,
          totalSalary: totalSal,
          taxBase: calcTax,
          childReduction: smallDed,
          appliedTaxReduction: smallDed,
          decisionTax: detTax,
          originalDeterminedTax: detTax,
          localTax: locTax,
          taxRefundTotal: yr.totalTax || 0,
          childReductionApply: yr.isSmallBusinessDeduction ? '90%' : '90%',
          childReductionApplyAmt: smallDed,
          decisionTaxApplyAmt: changedDetTax,
          recalcDeterminedTax: changedDetTax,
          localTaxApplyAmt: changedLocTax,
          recalcLocalTax: changedLocTax,
          decisionTaxRefundAmt: (changedDetTax + changedLocTax),
          refundExpectNational: totalRef,
          expectedRefundNational: totalRef,
          refundExpectLocal: localRef,
          expectedRefundLocal: localRef,
          courtFee: totalRef,
          isReductionEligible: (yr.isSmallBusiness || yr.isSmallBusinessDeduction) ? '여' : '부',
          correctionFileUrl: yr.correction_file || yr.correction_file_url || '',
          isRefundOverridden: false,
          rentRefundTotal,
          rentRefundExpectNational,
          rentRefundExpectLocal,
          dependentRefundTotal,
          dependentsCount: yr.dependentsCount !== null && yr.dependentsCount !== undefined ? Number(yr.dependentsCount) : undefined,
          seniorCount: yr.seniorCount !== null && yr.seniorCount !== undefined ? Number(yr.seniorCount) : undefined,
          disabledCount: yr.disabledCount !== null && yr.disabledCount !== undefined ? Number(yr.disabledCount) : undefined,
          childCount: yr.childCount !== null && yr.childCount !== undefined ? Number(yr.childCount) : undefined
        };

        const tempRegForm = {
          isMonthlyRent: clientDetails?.isMonthlyTenant || clientDetails?.isMonthlyRent ? '가' : '부',
          rentAllHouseholdsNoHouse: clientDetails?.rentAllHouseholdsNoHouse || '부',
          monthlyRentFee: clientDetails?.monthlyRentFee ? String(clientDetails.monthlyRentFee) : '',
          dependentsCount: Number(clientDetails?.dependentsCount) || 0,
          seniorCount: Number(clientDetails?.seniorCount) || 0,
          disabledCount: Number(clientDetails?.disabledCount) || 0,
          childCount: Number(clientDetails?.childCount) || 0,
          years: premappedYears
        };

        const yrDep = rawYrData.dependentsCount !== undefined ? rawYrData.dependentsCount : (Number(clientDetails?.dependentsCount) || 0);
        const yrSen = rawYrData.seniorCount !== undefined ? rawYrData.seniorCount : (Number(clientDetails?.seniorCount) || 0);
        const yrDis = rawYrData.disabledCount !== undefined ? rawYrData.disabledCount : (Number(clientDetails?.disabledCount) || 0);
        const yrChild = rawYrData.childCount !== undefined ? rawYrData.childCount : (Number(clientDetails?.childCount) || 0);

        let calculatedYrData = recalculateYearData(
          rawYrData,
          yrDep,
          yrSen,
          yrDis,
          yrChild,
          selectedFeeRate,
          clientDetails?.regNum || '',
          clientDetails?.hireDate ? clientDetails.hireDate.split('T')[0] : '',
          tempRegForm
        );

        // Check if calculated refund matches database saved refund. If not, it's a manual override!
        const calcNat = Number(calculatedYrData.refundExpectNational) || 0;
        const calcLoc = Number(calculatedYrData.refundExpectLocal) || 0;
        const savedNat = Number(totalRef) || 0;
        const savedLoc = Number(localRef) || 0;

        const sameYearWagesCount = premappedYears.filter(y => String(y.year) === String(rawYrData.year) && y.active).length;

        // Calculate old single-job refund for comparison to check if DB has old incorrect defaults
        const oldSingleForm = { ...tempRegForm, years: [rawYrData] };
        const singleCalculated = recalculateYearData(
          rawYrData,
          yrDep,
          yrSen,
          yrDis,
          yrChild,
          selectedFeeRate,
          clientDetails?.regNum || '',
          clientDetails?.hireDate ? clientDetails.hireDate.split('T')[0] : '',
          oldSingleForm
        );
        const oldSingleNat = Number(singleCalculated.refundExpectNational) || 0;

        let shouldOverride = false;
        if (sameYearWagesCount <= 1) {
          shouldOverride = (calcNat !== savedNat || calcLoc !== savedLoc);
        } else {
          const isOldSingleJobDefault = Math.abs(savedNat - oldSingleNat) <= 100;
          if (!isOldSingleJobDefault && (calcNat !== savedNat || calcLoc !== savedLoc)) {
            shouldOverride = true;
          }
        }

        if (shouldOverride) {
          rawYrData.isRefundOverridden = true;
          rawYrData.refundExpectNational = savedNat;
          rawYrData.refundExpectLocal = savedLoc;
          calculatedYrData = recalculateYearData(
            rawYrData,
            yrDep,
            yrSen,
            yrDis,
            yrChild,
            selectedFeeRate,
            clientDetails?.regNum || '',
            clientDetails?.hireDate ? clientDetails.hireDate.split('T')[0] : '',
            tempRegForm
          );
        }

        loadedYearsList.push(calculatedYrData);
      }

      const defaultYears = ['2021', '2022', '2023', '2024', '2025'];
      for (const defYr of defaultYears) {
        if (!loadedYearsSet.has(defYr)) {
          loadedYearsList.push({
            id: `temp_${defYr}`,
            year: defYr,
            active: false,
            isFileUploaded: false,
            pdfFile: null,
            fileURL: '',
            pdfUrl: '',
            workPeriod: '',
            workPlace: '',
            businessNumber: '',
            companyRegNum: '',
            birthDate: '',
            salaryTotal: 0,
            totalSalary: 0,
            taxBase: 0,
            childReduction: 0,
            appliedTaxReduction: 0,
            decisionTax: 0,
            originalDeterminedTax: 0,
            localTax: 0,
            taxRefundTotal: 0,
            childReductionApply: '90%',
            childReductionApplyAmt: 0,
            decisionTaxApplyAmt: 0,
            recalcDeterminedTax: 0,
            localTaxApplyAmt: 0,
            recalcLocalTax: 0,
            decisionTaxRefundAmt: 0,
            refundExpectNational: 0,
            expectedRefundNational: 0,
            refundExpectLocal: 0,
            expectedRefundLocal: 0,
            courtFee: 0,
            isReductionEligible: '가',
            correctionFileUrl: ''
          });
        }
      }

      loadedYearsList.sort((a, b) => {
        const yrA = Number(a.year) || 0;
        const yrB = Number(b.year) || 0;
        if (yrA !== yrB) return yrA - yrB;
        const dateA = a.workPeriod?.split('~')[0]?.trim() || '';
        const dateB = b.workPeriod?.split('~')[0]?.trim() || '';
        return dateA.localeCompare(dateB);
      });

      const yearsObj = loadedYearsList;

      // 3.3% 프리랜서 사업소득 데이터 로드 로직 추가
      const freelancerYearsObj: Record<string, any> = {
        '2021': { active: false, isFileUploaded: false, pdfFile: null, workPlace: '', businessNumber: '', totalIncome: '0', withholdingTax3: '0', localTax03: '0', totalWithholding33: '0', refundExpectNational: '0', refundExpectLocal: '0', courtFee: '0', expectedFeeAmt: '0' },
        '2022': { active: false, isFileUploaded: false, pdfFile: null, workPlace: '', businessNumber: '', totalIncome: '0', withholdingTax3: '0', localTax03: '0', totalWithholding33: '0', refundExpectNational: '0', refundExpectLocal: '0', courtFee: '0', expectedFeeAmt: '0' },
        '2023': { active: false, isFileUploaded: false, pdfFile: null, workPlace: '', businessNumber: '', totalIncome: '0', withholdingTax3: '0', localTax03: '0', totalWithholding33: '0', refundExpectNational: '0', refundExpectLocal: '0', courtFee: '0', expectedFeeAmt: '0' },
        '2024': { active: false, isFileUploaded: false, pdfFile: null, workPlace: '', businessNumber: '', totalIncome: '0', withholdingTax3: '0', localTax03: '0', totalWithholding33: '0', refundExpectNational: '0', refundExpectLocal: '0', courtFee: '0', expectedFeeAmt: '0' },
        '2025': { active: false, isFileUploaded: false, pdfFile: null, workPlace: '', businessNumber: '', totalIncome: '0', withholdingTax3: '0', localTax03: '0', totalWithholding33: '0', refundExpectNational: '0', refundExpectLocal: '0', courtFee: '0', expectedFeeAmt: '0' }
      };

      for (const yr of yearRecords) {
        if (!yr.freelancerActive) continue; // Skip pure wage records
        const yrKey = String(yr.year);
        if (yr.freelancerActive || yr.freelancerNetSalary > 0 || yr.freelancerCourtFee > 0 || yr.freelancerFileURL) {
          freelancerYearsObj[yrKey] = {
            active: true,
            isFileUploaded: Boolean(yr.freelancerFileURL),
            pdfFile: null,
            fileURL: yr.freelancerFileURL || '',
            pdfUrl: yr.freelancerFileURL || '',
            workPlace: yr.freelancerCompanyName || '',
            businessNumber: yr.freelancerCompanyRegNo || '',
            totalIncome: String(yr.freelancerNetSalary || 0),
            withholdingTax3: String(yr.freelancerDeterminedTax || 0),
            localTax03: String(yr.freelancerLocalTax || 0),
            totalWithholding33: String((yr.freelancerDeterminedTax || 0) + (yr.freelancerLocalTax || 0)),
            refundExpectNational: String(yr.freelancerRefundExpectNational || 0),
            refundExpectLocal: String(yr.freelancerRefundExpectLocal || 0),
            courtFee: String(yr.freelancerCourtFee || 0),
            expectedFeeAmt: String(yr.freelancerExpectedFeeAmt || 0),
            incomeTypeCode: yr.freelancerIncomeTypeCode || '3.3%',
            isNonRefundable: Boolean(yr.freelancerIsNonRefundable)
          };
        }
      }

      setRegForm(prev => ({
        ...prev,
        clientId: clientDetails?.id || '',
        serial: clientDetails?.serial || customer.id || 0,
        name: clientDetails?.name || customer.name,
        foreignerNumber: formatForeignerNumber(clientDetails?.regNum || customer.birthDate || ''),
        nationality: clientDetails?.country || customer.nationality,
        managerName: (clientDetails?.managerId ? dbManagers.find(m => m.id === clientDetails.managerId)?.name : '') || customer.managerName || clientDetails?.managerName || '관리자',
        phone: clientDetails?.phone || '',
        telecom: clientDetails?.phoneComp || clientDetails?.phoneCompany || 'KT',
        visaType: clientDetails?.visa || customer.visa,
        visaExpiry: clientDetails?.visaExpireDate ? clientDetails.visaExpireDate.split('T')[0] : '',
        isMonthlyRent: clientDetails?.isMonthlyTenant || clientDetails?.isMonthlyRent ? '가' : '부',
        refundBankName: clientDetails?.bank || '',
        refundBank: clientDetails?.bankAccount || '',
        refundStatus: normalizeRefundStatus(clientDetails?.paybackProgress || customer.refundStatus || '◎경정상담중'),
        residentRegisterAddress: clientDetails?.address || '',
        residentAddress: clientDetails?.hireDate ? clientDetails.hireDate.split('T')[0] : '',
        deductionSubmissionStatus: clientDetails?.taxReductionProgress || '◎제출이력없음',
        deductionSentDate: clientDetails?.taxReductionSentDate ? clientDetails.taxReductionSentDate.split('T')[0] : '',
        additionalApplyPerformance: clientDetails?.isAdditionalPayback || clientDetails?.isAdditionalApply ? '가' : '부',
        claimCompleteDate: clientDetails?.rectificationRequestDate ? clientDetails.rectificationRequestDate.split('T')[0] : '',
        claimRequestDate: clientDetails?.additionalApplyDate ? clientDetails.additionalApplyDate.split('T')[0] : '',
        feeRate: Number(clientDetails?.feeRate) || (clientDetails?.feeMethod ? Number(clientDetails.feeMethod.match(/\d+/)?.[0] || 22) : 22),
        feePaymentStatus: clientDetails?.feeMethod || (clientDetails?.feeRate ? `후불 ${clientDetails.feeRate}%` : '후불 22%'),
        taxReductionApplyDateStart: clientDetails?.taxReductionApplyDateStart ? clientDetails.taxReductionApplyDateStart.split('T')[0] : '',
        taxReductionApplyDateEnd: clientDetails?.taxReductionApplyDateEnd ? clientDetails.taxReductionApplyDateEnd.split('T')[0] : '',
        hometaxId: clientDetails?.hometaxId || '',
        hometaxPw: clientDetails?.hometaxPw || '',
        snsName: clientDetails?.facebookName || '',
        snsAddress: clientDetails?.facebookURL || '',
        customerGrade: clientDetails?.clientRank || '',
        greenContractDate: clientDetails?.recordFileDate ? clientDetails.recordFileDate.split('T')[0] : '',
        landlordName: clientDetails?.landlordName || '',
        landlordRegNum: clientDetails?.landlordRegNum || '',
        rentHousingType: clientDetails?.rentHousingType || '오피스텔',
        rentHousingSize: clientDetails?.rentHousingSize ? String(clientDetails.rentHousingSize) : '',
        rentLeaseStart: clientDetails?.rentLeaseStart ? clientDetails.rentLeaseStart.split('T')[0] : '',
        rentLeaseEnd: clientDetails?.rentLeaseEnd ? clientDetails.rentLeaseEnd.split('T')[0] : '',
        monthlyRentFee: clientDetails?.monthlyRentFee ? String(clientDetails.monthlyRentFee) : '',
        rentContractor: clientDetails?.rentContractor || '본인',
        rentHouseholder: clientDetails?.rentHouseholder || '세대주',
        rentAllHouseholdsNoHouse: clientDetails?.rentAllHouseholdsNoHouse || '부',
        rentContractDocUrl: clientDetails?.rentContractDocUrl || '',
        rentReceiptDocUrl: clientDetails?.rentReceiptDocUrl || '',
        dependentsCount: Number(clientDetails?.dependentsCount) || 0,
        seniorCount: Number(clientDetails?.seniorCount) || 0,
        disabledCount: Number(clientDetails?.disabledCount) || 0,
        childCount: Number(clientDetails?.childCount) || 0,
        familyDocUrl: Array.isArray(clientDetails?.familyDocUrl)
          ? clientDetails.familyDocUrl
          : (clientDetails?.familyDocUrl ? [clientDetails.familyDocUrl] : []),
        remittanceDocUrl: Array.isArray(clientDetails?.remittanceDocUrl)
          ? clientDetails.remittanceDocUrl
          : (clientDetails?.remittanceDocUrl ? [clientDetails.remittanceDocUrl] : []),
        familyDocFile: [] as File[],
        remittanceDocFile: [] as File[],
        refundPerformance: String(clientDetails?.refund_performance || 0),
        refundPerformanceDate: clientDetails?.refund_performance_date ? clientDetails.refund_performance_date.split('T')[0] : '',
        feeReceivedPerformance: String(clientDetails?.fee_performance || 0),
        feeReceivedDate: clientDetails?.fee_performance_date ? clientDetails.fee_performance_date.split('T')[0] : '',
        companyAddress: clientDetails?.companyAddress || '',
        companyPhone: clientDetails?.companyPhone || '',
        companyIndustry: clientDetails?.companyIndustry || '',
        consentStatus: clientDetails?.consentStatus || '대기',
        arcImageUrl: clientDetails?.arcImageUrl || '',
        signatureImageUrl: clientDetails?.signatureImageUrl || '',
        contractStatus: clientDetails?.contractStatus || '대기',
        contractSignatureUrl: clientDetails?.contractSignatureUrl || '',
        contractConsentDate: clientDetails?.contractConsentDate || null,
        isNextYearApply: clientDetails?.isNextYearApply || false,
        years: yearsObj,
        freelancerYears: freelancerYearsObj,
        // 작성 중이던 메모 입력칸은 고객 전환 시 반드시 비움 (이전 고객 메모 혼입 방지)
        consultMemo: ''
      }));

      const loadedFeeRate = Number(clientDetails?.feeRate) || (clientDetails?.feeMethod ? Number(clientDetails.feeMethod.match(/\d+/)?.[0] || 22) : 22);
      setSelectedFeeRate(loadedFeeRate);

      setCurrentView('registration');
      const displayName = customer?.name || regForm.name || '고객';
      showToast(`${displayName} 님의 고객 등록 관리 화면을 열었습니다.`, 'success');
    } catch (err) {
      if (!isLatestCustomerLoad(loadRequestId)) return;
      console.error('Error loading customer details:', err);
      // 이전에는 이름 등 4개 필드만 새 고객으로 바꾸고 clientId/serial은 이전 고객 값을 유지한 채
      // 화면을 열어, 메모·저장이 이전 고객에게 기록되는 사고가 발생할 수 있었음.
      // → 신원이 뒤섞인 상태로 화면을 열지 않고 오류만 안내한다.
      showToast(`${customer.name || '고객'} 님의 상세 정보를 불러오지 못했습니다. 잠시 후 다시 시도해 주세요.`, 'error');
    }
  };

  // Restore view state from URL query parameters on initial load or login
  useEffect(() => {
    if (!isLoggedIn) return;
    if (!currentManagerCountry) return;

    let parsedCountry = getCountryFromPath(dbTeams);

    if (isSuperAdmin) {
      parsedCountry = 'ALL';
      setPathCountry('ALL');
      const params = new URLSearchParams(window.location.search);
      const newSearch = params.toString();
      const newUrl = `/all` + (newSearch ? '?' + newSearch : '');
      window.history.replaceState({}, document.title, newUrl);
    } else if (!parsedCountry) {
      const managerCountry = currentManagerCountry || '미얀마';
      const code = getCodeFromCountry(dbTeams, managerCountry);
      const params = new URLSearchParams(window.location.search);
      const newSearch = params.toString();
      const newUrl = `/${code}` + (newSearch ? '?' + newSearch : '');
      window.history.replaceState({}, document.title, newUrl);
      setPathCountry(managerCountry);
      parsedCountry = managerCountry;
    } else {
      setPathCountry(parsedCountry);
    }

    if (!currentManager?.isAdmin && currentManager?.teamId !== 1 && currentManagerCountry && currentManagerCountry !== 'ALL' && parsedCountry !== currentManagerCountry) {
      if (parsedCountry === 'ALL') {
        alert('⚠️ 귀하는 전체 고객 정보를 조회할 권한이 없습니다.');
        const code = getCodeFromCountry(dbTeams, currentManagerCountry);
        const params = new URLSearchParams(window.location.search);
        const newSearch = params.toString();
        const newUrl = `/${code}` + (newSearch ? '?' + newSearch : '');
        window.history.replaceState({}, document.title, newUrl);
        setPathCountry(currentManagerCountry);
        return;
      }

      const confirmAccess = window.confirm(`⚠️ 귀하는 [${currentManagerCountry}팀] 매니저입니다. 현재 [${parsedCountry}팀] 고객 정보를 열람/수정하시겠습니까?`);
      if (!confirmAccess) {
        const code = getCodeFromCountry(dbTeams, currentManagerCountry);
        const params = new URLSearchParams(window.location.search);
        const newSearch = params.toString();
        const newUrl = `/${code}` + (newSearch ? '?' + newSearch : '');
        window.history.replaceState({}, document.title, newUrl);
        setPathCountry(currentManagerCountry);
        return;
      }
    }

    const params = initialUrlParamsRef.current;
    const view = params.get('view');
    const serial = params.get('serial');
    if (view === 'registration' && serial) {
      const serialNum = Number(serial);
      if (serialNum) {
        // 안전장치: dbManagers가 완전히 로드될 때까지 고객 등록 화면 열기를 대기
        if (!dbManagers || dbManagers.length === 0) {
          return;
        }
        // 이미 이 serial로 성공적으로 열었으면 중복 호출 방지
        if (urlRegistrationOpenedRef.current === serialNum) {
          return;
        }
        const foundCustomer = customers.find(c => c.id === serialNum || c.uuid === serial);
        if (foundCustomer) {
          urlRegistrationOpenedRef.current = serialNum;
          handleOpenCustomerRegistration(foundCustomer);
        } else {
          // customers 목록에 없어도 serial로 DB 직접 조회
          urlRegistrationOpenedRef.current = serialNum;
          handleOpenCustomerRegistration({ id: serialNum, name: '고객' } as any);
        }
      }
    }
  }, [isLoggedIn, currentManagerCountry, dbTeams, customers, dbManagers, isSuperAdmin]);

  // Synchronize view state to URL query parameters
  useEffect(() => {
    if (!isLoggedIn) return;
    const params = new URLSearchParams(window.location.search);
    if (currentView === 'registration' && regForm.serial) {
      params.set('view', 'registration');
      params.set('serial', String(regForm.serial));
    } else {
      params.delete('view');
      params.delete('serial');
    }
    const newSearch = params.toString();
    // 총괄관리자(isSuperAdmin)는 어떤 고객을 조회하든 항상 '/all' 경로 고정
    const activeCountry = isSuperAdmin
      ? 'ALL'
      : ((currentView === 'registration' && regForm.nationality)
          ? regForm.nationality
          : pathCountry);
    const code = getCodeFromCountry(dbTeams, activeCountry);
    const newUrl = `/${code}` + (newSearch ? '?' + newSearch : '');
    window.history.replaceState({}, document.title, newUrl);
  }, [currentView, regForm.serial, regForm.nationality, isLoggedIn, pathCountry, dbTeams, isSuperAdmin]);

  const handleSelectAll = (checked: boolean) => {
    if (checked) setSelectedIds(filteredCustomers.map(c => c.id));
    else setSelectedIds([]);
  };

  const handleSelectRow = (id: number, checked: boolean) => {
    if (checked) setSelectedIds(prev => [...prev, id]);
    else setSelectedIds(prev => prev.filter(item => item !== id));
  };

  const handleDeleteCustomers = async () => {
    if (!isSuperAdmin) {
      showToast('⚠️ 고객 데이터 삭제 권한이 없습니다. (최고 관리자만 삭제 가능)', 'error');
      return;
    }
    if (selectedIds.length === 0) {
      showToast('삭제할 항목을 체크박스로 선택해 주세요.', 'error');
      return;
    }
    if (window.confirm(`선택한 ${selectedIds.length}건의 데이터를 정말 삭제하시겠습니까?`)) {
      const targetIds = [...selectedIds];
      updateCustomersLocally(prev => prev.filter(c => !targetIds.includes(c.id)));
      setSelectedIds([]);
      showToast('선택한 고객 데이터를 삭제하는 중입니다...', 'info');
      await deleteClientsFromSupabase(targetIds);
      showToast(`${targetIds.length}건의 고객 데이터 삭제가 완벽히 처리되었습니다.`, 'success');
    }
  };

  // Export to Excel (CSV)
  const handleExportExcel = () => {
    if (filteredCustomers.length === 0) {
      showToast('내보낼 데이터가 없습니다.', 'error');
      return;
    }
    const headers = ['번호', '등록일', '국적', '이름', '생년월일', '비자', '회사명', '환급처리상태', '월세여부', '담당자'];
    const csvRows = [headers.join(',')];

    filteredCustomers.forEach(c => {
      csvRows.push([
        c.id,
        `"${c.registeredDate}"`,
        `"${c.nationality}"`,
        `"${c.name}"`,
        `"${c.birthDate}"`,
        `"${c.visa}"`,
        `"${c.companyName}"`,
        `"${c.refundStatus}"`,
        `"${c.monthlyRent}"`,
        `"${c.managerName}"`
      ].join(','));
    });

    const csvContent = '\uFEFF' + csvRows.join('\n');
    const blob = new Blob([csvContent], { type: 'text/csv;charset=utf-8;' });
    const url = URL.createObjectURL(blob);
    const link = document.createElement('a');
    link.href = url;
    link.download = `노벨세무회계_고객목록_${new Date().toISOString().slice(0, 10)}.csv`;
    document.body.appendChild(link);
    link.click();
    document.body.removeChild(link);
    showToast('엑셀 다운로드가 완료되었습니다.', 'success');
  };

  // Save complex registration form
  // 저장 버튼을 순간적으로 두 번 눌러도 저장이 한 번만 실행되도록 잠금 (더블클릭 중복 등록 방지)
  const handleSaveRegistration = async () => {
    if (isSavingRegistrationRef.current) return;
    isSavingRegistrationRef.current = true;
    try {
      await runSaveRegistration();
    } finally {
      isSavingRegistrationRef.current = false;
    }
  };

  const runSaveRegistration = async () => {
    if (!regForm.name) {
      showToast('신청인 이름은 필수입니다.', 'error');
      return;
    }

    if (pathCountry && pathCountry !== 'ALL' && regForm.nationality !== pathCountry) {
      const confirmSave = window.confirm(`⚠️ 현재 작업 중인 경로(팀 영역)는 [${pathCountry}]입니다. 저장하려는 고객의 국적은 [${regForm.nationality}]입니다. 이 국적으로 저장을 계속 진행하시겠습니까?`);
      if (!confirmSave) {
        return;
      }
    }

    // 신규 등록이면 같은 외국인등록번호의 기존 고객이 있는지 먼저 확인 (나중에 다시 등록하는 중복 방지)
    if (!regForm.clientId) {
      const matches = await findClientsByRegNum(regForm.foreignerNumber || '');
      if (matches === null) {
        showToast('서버 지연으로 중복 고객 확인을 하지 못했습니다. 저장은 계속 진행합니다.', 'info');
      } else if (matches.length > 0) {
        const decision = askDuplicateDecision(
          matches,
          managerId => dbManagers.find(m => m.id === managerId)?.name || '미지정'
        );
        if (decision === 'cancel') return;
        if (decision === 'open-existing') {
          const target = matches[0];
          handleOpenCustomerRegistration({ id: target.serial, uuid: target.id, name: target.name } as Customer);
          return;
        }
      }
    }

    const nextId = customers.length > 0 ? Math.max(...customers.map(c => c.id)) + 1 : 24708;
    const today = new Date();
    const formattedDate = `${String(today.getFullYear()).slice(-2)}. ${today.getMonth() + 1}. ${today.getDate()}.`;

    // Gather uploaded PDF file objects dynamically mapping by each yrData's id
    const pdfFiles: Record<string, File | null> = {};
    (regForm.years || []).forEach((y: any) => {
      if (y.pdfFile) {
        pdfFiles[y.id] = y.pdfFile;
      }
    });

    const isUpdate = Boolean(regForm.serial && regForm.serial > 0);

    // 동기화 진행 상태 모달 열기 (화면 이탈 및 브라우저 닫기 차단)
    setSaveSyncModalState({
      isOpen: true,
      status: 'syncing',
      customerName: regForm.name || '고객',
      isUpdate,
      serial: regForm.serial || undefined
    });

    showToast('Supabase 클라우드 저장소에 고객 정보 및 PDF 파일 동기화를 진행 중입니다...', 'info');

    try {
      const payloadForm = {
        ...regForm,
        managerId: regForm.managerId || (currentManager?.name === regForm.managerName ? currentManager?.id : null)
      };
      const res = await saveRegistrationToSupabase(payloadForm, pdfFiles);
      if (res && res.success) {
        // Map registration form to simplified list view customer using actual serial from DB
        const actualSerial = res.serial || regForm.serial || nextId;

        let companyName = '-';
        for (let i = (regForm.years || []).length - 1; i >= 0; i--) {
          const yrData = regForm.years[i];
          if (yrData?.active && yrData.workPlace) {
            companyName = yrData.workPlace;
            break;
          }
        }

        const savedCustomerItem: Customer = {
          id: actualSerial,
          uuid: res.clientId || regForm.clientId || undefined,
          registeredDate: formattedDate,
          nationality: regForm.nationality,
          name: regForm.name.toUpperCase(),
          birthDate: formatForeignerNumber(regForm.foreignerNumber),
          visa: regForm.visaType,
          companyName: companyName,
          refundStatus: regForm.refundStatus,
          submissionStatus: regForm.deductionSubmissionStatus,
          monthlyRent: regForm.isMonthlyRent === '가' ? '예' : '아니오',
          claimDate: regForm.claimCompleteDate || '-',
          additionalApplyDate: regForm.claimRequestDate || '-',
          additionalPerformance: Number(regForm.additionalApplyPerformance) || 0,
          managerCountry: regForm.nationality,
          managerName: regForm.managerName || managers.find(m => m.country === regForm.nationality)?.name || managers[0].name,
          phone: regForm.phone || '',
          consentStatus: regForm.consentStatus || '대기',
          arcImageUrl: regForm.arcImageUrl || '',
          signatureImageUrl: regForm.signatureImageUrl || '',
          visaExpireDate: regForm.visaExpiry || '',
          isNextYearApply: regForm.isNextYearApply
        };

        // 업데이트라도 목록에 아직 없으면(직전 저장이 중간에 실패한 신규 고객) 맨 앞에 추가
        updateCustomersLocally(prev =>
          isUpdate && prev.some(c => c.id === regForm.serial)
            ? prev.map(c => c.id === regForm.serial ? savedCustomerItem : c)
            : [savedCustomerItem, ...prev]
        );

        // Update temp IDs with real DB IDs, clear deletedYearIds, and update serial/clientId
        setRegForm(prev => {
          const updatedYears = (prev.years || []).map((y: any) => {
            if (res.updatedYearIdsMap && res.updatedYearIdsMap[y.id]) {
              return { ...y, id: String(res.updatedYearIdsMap[y.id]) };
            }
            return y;
          });
          return {
            ...prev,
            clientId: res.clientId || prev.clientId,
            serial: actualSerial,
            years: updatedYears,
            deletedYearIds: [],
            familyDocFile: [],
            remittanceDocFile: [],
            familyDocUrl: res.familyDocUrl || prev.familyDocUrl,
            remittanceDocUrl: res.remittanceDocUrl || prev.remittanceDocUrl,
            consultMemo: ''
          };
        });

        // 완벽 동기화 완료 확인 팝업 모달 띄우기
        setSaveSyncModalState({
          isOpen: true,
          status: 'completed',
          customerName: regForm.name || '고객',
          isUpdate,
          serial: actualSerial
        });

        showToast('고객 정보, 정산 결과 및 PDF 파일이 Supabase DB에 완벽히 동기화되었습니다!', 'success');
      } else {
        const errObj = (res.error || {}) as any;
        const errMsg = errObj.message || (typeof res.error === 'string' ? res.error : '알 수 없는 DB 오류');
        const errCode = errObj.code || 'N/A';
        const errDetails = errObj.details || '없음';
        const errHint = errObj.hint || '없음';

        // 고객 기본정보는 이미 신규 등록된 경우: 그 고객 번호를 기억해 두어 다시 저장 시 이어서 저장 (중복 등록 방지)
        const partialClientId: string | null = (res as any).clientId || null;
        const partialSerial: number | null = (res as any).serial || null;
        if (!regForm.clientId && partialClientId) {
          const partialYearIds: Record<string, any> = (res as any).updatedYearIdsMap || {};
          setRegForm(prev => ({
            ...prev,
            clientId: partialClientId,
            serial: partialSerial || prev.serial,
            years: (prev.years || []).map((y: any) =>
              partialYearIds[y.id] ? { ...y, id: String(partialYearIds[y.id]) } : y
            )
          }));
        }

        setSaveSyncModalState({
          isOpen: true,
          status: 'error',
          customerName: regForm.name || '고객',
          isUpdate,
          errorMessage: errMsg
        });

        alert(
          "[Supabase 저장 실패 상세 안내]\n\n" +
          "• 에러 메시지: " + errMsg + "\n" +
          "• 에러 코드 (SQLSTATE): " + errCode + "\n" +
          "• 상세 내용: " + errDetails + "\n" +
          "• 힌트: " + errHint + "\n\n" +
          "[전송한 입력값 정보]\n" +
          "- 신청인 이름: " + regForm.name + "\n" +
          "- 외국인 등록번호: " + regForm.foreignerNumber + "\n" +
          "- 담당자 이름: " + regForm.managerName + "\n" +
          "- 고객 UUID (clientId): " + (regForm.clientId || "신규 등록 (없음)") + "\n" +
          "- 고객 일련번호 (serial): " + (regForm.serial || partialSerial || "신규 등록 (없음)") + "\n\n" +
          (!regForm.clientId && partialClientId
            ? "※ 고객 기본정보는 고유번호 #" + (partialSerial || '-') + "로 이미 등록되었습니다.\n   [저장]을 다시 누르면 새로 만들지 않고 이 고객에 이어서 저장됩니다.\n\n"
            : "") +
          "이 팝업 내용을 캡처하거나 텍스트를 복사하여 개발자에게 전달해 주세요."
        );
        showToast(`Supabase 저장 실패: ${errMsg}`, 'error');
      }
    } catch (err: any) {
      console.warn('Supabase save error:', err);
      const exceptionMsg = err.message || String(err);

      setSaveSyncModalState({
        isOpen: true,
        status: 'error',
        customerName: regForm.name || '고객',
        isUpdate,
        errorMessage: exceptionMsg
      });

      alert(
        "[Supabase 저장 예외 발생]\n\n" +
        "• 예외 메시지: " + exceptionMsg + "\n" +
        "• Stack Trace: " + (err.stack || "없음") + "\n\n" +
        "이 팝업 내용을 캡처하거나 텍스트를 복사하여 개발자에게 전달해 주세요."
      );
      showToast(`Supabase 저장 예외: ${exceptionMsg}`, 'error');
    }

    // setCurrentView('customer'); // Return to list view
  };







  const handleSaveConsultInfo = async () => {
    if (!regForm.clientId) {
      showToast('상담 정보를 저장할 고객이 선택되지 않았습니다.', 'error');
      return;
    }
    showToast('상담 정보를 저장 중입니다...', 'info');
    try {
      const { error } = await supabase
        .from('Client')
        .update({
          facebookName: regForm.snsName || '',
          facebookURL: regForm.snsAddress || '',
          hometaxId: regForm.hometaxId || '',
          hometaxPw: regForm.hometaxPw || '',
          clientRank: regForm.customerGrade || '',
          recordFileDate: (regForm.greenContractDate && regForm.greenContractDate !== '') ? new Date(regForm.greenContractDate).toISOString() : null,
          refund_performance: Number(regForm.refundPerformance) || 0,
          refund_performance_date: (regForm.refundPerformanceDate && regForm.refundPerformanceDate !== '') ? new Date(regForm.refundPerformanceDate).toISOString() : null,
          fee_performance: Number(regForm.feeReceivedPerformance) || 0,
          fee_performance_date: (regForm.feeReceivedDate && regForm.feeReceivedDate !== '') ? new Date(regForm.feeReceivedDate).toISOString() : null,
          companyAddress: regForm.companyAddress || '',
          companyPhone: regForm.companyPhone || '',
          companyIndustry: regForm.companyIndustry || '',
          updatedAt: new Date().toISOString()
        })
        .eq('id', regForm.clientId);

      if (error) {
        throw error;
      }

      showToast('상담 정보가 Supabase DB에 성공적으로 저장되었습니다.', 'success');
    } catch (err: any) {
      console.error('Error saving consult info:', err);
      showToast('상담 정보 저장 실패: ' + err.message, 'error');
    }
  };

  const {
    triggerConsolidatedExcelDownload,
    triggerExcelDownload,
    triggerKoreanInvoiceDownload
  } = useExcelHandlers(
    regForm,
    selectedFeeRate,
    targetYears,
    invoiceLanguage,
    showToast,
    handleSaveConsultInfo
  );
  const handleLogout = async () => {
    try {
      await supabase.auth.signOut();
      setIsLoggedIn(false);
      setCurrentManager(null);
      showToast('로그아웃되었습니다.', 'info');
    } catch (err: any) {
      console.error('Logout error:', err);
      setIsLoggedIn(false);
      setCurrentManager(null);
    }
  };

  const handleResetFilters = () => {
    setSearchQuery('');
    setSelectedNationality('');
    setSelectedRefundStatus('');
    setSelectedManager('');
    setFilterBeforeDate('');
    setFilterCompanyName('');
    setFilterVisaType('');
    setFilterBirthDate('');
    setFilterForeignerNumber('');
    setFilterRegDate('');
    setFilterMonthlyRent('');
    showToast('필터가 초기화되었습니다.', 'info');
  };

  // 탭별 카운트 계산
  const tabCounts = useMemo(() => {
    let all = 0;
    let inProgress = 0;
    let feeCompleted = 0;
    let nextYear = 0;

    const excludedStatuses = EXCLUDED_REFUND_STATUSES;

    const matchCountryName = (countryA?: string, countryB?: string): boolean => {
      if (!countryA || !countryB) return false;
      const cleanA = countryA.replace(/팀$/, '').trim().toLowerCase();
      const cleanB = countryB.replace(/팀$/, '').trim().toLowerCase();
      return cleanA === cleanB || cleanA.includes(cleanB) || cleanB.includes(cleanA);
    };

    customers.forEach(c => {
      // 권한 필터링: 관리자는 국가/팀 필터, 일반 매니저는 본인 배정 고객 1:1 기준
      let matchesAuthority = true;
      if (isSuperAdmin) {
        const activeCountryFilter = pathCountry && pathCountry !== 'ALL' ? pathCountry : null;
        matchesAuthority = activeCountryFilter
          ? matchCountryName(c.managerCountry, activeCountryFilter)
          : true;
      } else {
        const curMgrName = currentManager?.name?.trim();
        const curMgrId = currentManager?.id;
        matchesAuthority = Boolean(
          (curMgrId && c.managerId ? c.managerId === curMgrId : (curMgrName && c.managerName && c.managerName.trim() === curMgrName))
        );
      }
      if (!matchesAuthority) return;

      all++;
      if (!excludedStatuses.includes(c.refundStatus)) {
        inProgress++;
      }
      if (isFeeCompletedStatus(c.refundStatus)) {
        feeCompleted++;
      }
      if (c.isNextYearApply) {
        nextYear++;
      }
    });

    return { all, inProgress, feeCompleted, nextYear };
  }, [customers, pathCountry, isSuperAdmin, currentManager]);

  const matchCountryName = (countryA?: string, countryB?: string): boolean => {
    if (!countryA || !countryB) return false;
    const cleanA = countryA.replace(/팀$/, '').trim().toLowerCase();
    const cleanB = countryB.replace(/팀$/, '').trim().toLowerCase();
    return cleanA === cleanB || cleanA.includes(cleanB) || cleanB.includes(cleanA);
  };

  const filteredCustomers = customers.filter(c => {
    // 권한 필터링: 관리자는 국가/팀 필터, 일반 매니저는 본인 배정 고객 1:1 기준
    let matchesAuthority = true;
    if (isSuperAdmin) {
      const activeCountryFilter = pathCountry && pathCountry !== 'ALL' ? pathCountry : null;
      matchesAuthority = activeCountryFilter
        ? matchCountryName(c.managerCountry, activeCountryFilter)
        : true;
    } else {
      const curMgrName = currentManager?.name?.trim();
      const curMgrId = currentManager?.id;
      matchesAuthority = Boolean(
        (curMgrId && c.managerId ? c.managerId === curMgrId : (curMgrName && c.managerName && c.managerName.trim() === curMgrName))
      );
    }

    if (!matchesAuthority) return false;

    const cleanSearch = searchQuery.trim();
    const cleanSearchDigits = cleanSearch.replace(/\D/g, '');

    const matchesSearch =
      c.name.toLowerCase().includes(cleanSearch.toLowerCase()) ||
      c.companyName.toLowerCase().includes(cleanSearch.toLowerCase()) ||
      String(c.id).includes(cleanSearch) ||
      (c.birthDate && c.birthDate.replace(/-/g, '').includes(cleanSearch.replace(/-/g, ''))) ||
      Boolean(
        c.phone && (
          c.phone.toLowerCase().includes(cleanSearch.toLowerCase()) ||
          (cleanSearchDigits.length > 0 && c.phone.replace(/\D/g, '').includes(cleanSearchDigits))
        )
      );

    const matchesNationality = selectedNationality ? matchCountryName(c.nationality, selectedNationality) : true;
    const matchesRefundStatus = selectedRefundStatus ? c.refundStatus === selectedRefundStatus : true;
    const matchesManager = selectedManager ? c.managerName === selectedManager : true;

    // Helper to parse dates formatted as "26. 7. 22."
    const parseRegisteredDate = (dateStr: string): Date | null => {
      if (!dateStr || dateStr === '-') return null;
      const parts = dateStr.split('.').map(p => p.trim()).filter(Boolean);
      if (parts.length === 3) {
        const year = 2000 + parseInt(parts[0], 10);
        const month = parseInt(parts[1], 10) - 1;
        const day = parseInt(parts[2], 10);
        return new Date(year, month, day);
      }
      return null;
    };

    let matchesBeforeDate = true;
    if (filterBeforeDate) {
      const bDate = new Date(filterBeforeDate);
      bDate.setHours(0, 0, 0, 0);
      const regDate = parseRegisteredDate(c.registeredDate);
      if (regDate) {
        regDate.setHours(0, 0, 0, 0);
        matchesBeforeDate = regDate < bDate;
      } else {
        matchesBeforeDate = false;
      }
    }

    let matchesRegDate = true;
    if (filterRegDate) {
      const targetDate = new Date(filterRegDate);
      targetDate.setHours(0, 0, 0, 0);
      const regDate = parseRegisteredDate(c.registeredDate);
      if (regDate) {
        regDate.setHours(0, 0, 0, 0);
        matchesRegDate = regDate.getTime() === targetDate.getTime();
      } else {
        matchesRegDate = false;
      }
    }

    const matchesCompanyName = filterCompanyName
      ? c.companyName.toLowerCase().includes(filterCompanyName.toLowerCase())
      : true;

    const matchesVisaType = filterVisaType
      ? c.visa.toLowerCase().includes(filterVisaType.toLowerCase())
      : true;

    const matchesBirthDate = filterBirthDate
      ? c.birthDate.replace(/-/g, '').includes(filterBirthDate.replace(/-/g, ''))
      : true;

    const matchesForeignerNumber = filterForeignerNumber
      ? c.birthDate && c.birthDate.replace(/-/g, '').includes(filterForeignerNumber.replace(/-/g, ''))
      : true;

    const matchesMonthlyRent = filterMonthlyRent
      ? c.monthlyRent === filterMonthlyRent
      : true;

    // 탭 필터링
    let matchesTab = true;
    if (selectedTab === 'inProgress') {
      const excludedStatuses = EXCLUDED_REFUND_STATUSES;
      matchesTab = !excludedStatuses.includes(c.refundStatus);
    } else if (selectedTab === 'feeCompleted') {
      matchesTab = isFeeCompletedStatus(c.refundStatus);
    } else if (selectedTab === 'nextYear') {
      matchesTab = c.isNextYearApply === true;
    }

    return matchesSearch &&
      matchesNationality &&
      matchesRefundStatus &&
      matchesManager &&
      matchesBeforeDate &&
      matchesRegDate &&
      matchesCompanyName &&
      matchesVisaType &&
      matchesBirthDate &&
      matchesForeignerNumber &&
      matchesMonthlyRent &&
      matchesTab;
  });

  const totalPages = Math.max(1, Math.ceil(filteredCustomers.length / itemsPerPage));
  const displayedCustomers = filteredCustomers
    .slice((currentPage - 1) * itemsPerPage, currentPage * itemsPerPage)
    .map(c => {
      const edit = tempInlineEdits[c.id];
      if (edit) {
        return {
          ...c,
          ...edit
        };
      }
      return c;
    });

  return (
    <>
      {toast && (
        <div className="toast">
          <CheckCircle2 size={16} color={toast.type === 'error' ? '#ff4b4b' : '#2db74f'} />
          <span>{toast.message}</span>
        </div>
      )}

      {currentView === 'consent' && (
        <ConsentPage token={consentToken || ''} onBackToLogin={() => {
          window.history.replaceState({}, document.title, window.location.pathname);
          setCurrentView('customer');
        }} />
      )}

      {currentView === 'contract' && (
        <ContractPage token={consentToken || ''} onBackToLogin={() => {
          window.history.replaceState({}, document.title, window.location.pathname);
          setCurrentView('customer');
        }} />
      )}

      {isSessionChecking && (
        <div style={{ display: 'flex', justifyContent: 'center', alignItems: 'center', height: '100vh', width: '100vw', backgroundColor: '#0f172a', color: '#ffffff', fontSize: '15px', fontWeight: 'bold', flexDirection: 'column', gap: '16px', position: 'fixed', top: 0, left: 0, zIndex: 9999 }}>
          <div style={{
            width: '40px',
            height: '40px',
            border: '4px solid rgba(255, 255, 255, 0.1)',
            borderTop: '4px solid #3b82f6',
            borderRadius: '50%',
            animation: 'spin 1s linear infinite'
          }}>
            <style>{`
              @keyframes spin {
                0% { transform: rotate(0deg); }
                100% { transform: rotate(360deg); }
              }
            `}</style>
          </div>
          <span>보안 인증 세션을 확인하는 중입니다...</span>
        </div>
      )}

      {!isLoggedIn && !isSessionChecking && currentView !== 'consent' && currentView !== 'contract' && (
        <AuthView
          setIsLoggedIn={setIsLoggedIn}
          setCurrentManager={setCurrentManager}
          setRegForm={setRegForm}
          showToast={showToast}
          dbTeams={dbTeams}
        />
      )}

      {isLoggedIn && currentView !== 'consent' && currentView !== 'contract' && (
        <div className="app-container notranslate" translate="no">
          {/* Sidebar */}
          <aside className="sidebar">
            <div className="sidebar-logo">
              <img src="/logo_n.png" alt="Novel Tax Logo" style={{ width: '36px', height: '36px', borderRadius: '8px', objectFit: 'cover' }} />
              <div className="sidebar-logo-text">
                <span className="logo-title">노벨 세무회계 연구</span>
                <span className="logo-subtitle">TAX & ACCOUNTING</span>
              </div>
            </div>

            <nav className="sidebar-menu">
              <button
                className={`sidebar-item ${currentView === 'customer' || currentView === 'registration' ? 'active' : ''}`}
                onClick={() => {
                  if (isSuperAdmin) {
                    setPathCountry('ALL');
                    const params = new URLSearchParams(window.location.search);
                    params.delete('view');
                    params.delete('serial');
                    const newSearch = params.toString();
                    window.history.replaceState({}, document.title, `/all` + (newSearch ? '?' + newSearch : ''));
                  }
                  setCurrentView('customer');
                }}
              >
                <UserCheck size={18} />
                고객등록 관리
              </button>
              {currentManager?.email === 'admin@novel.com' && (
                <button
                  className={`sidebar-item ${currentView === 'dashboard' ? 'active' : ''}`}
                  onClick={() => setCurrentView('dashboard')}
                >
                  <BarChart3 size={18} />
                  통계 및 실적 대시보드
                </button>
              )}
              <button
                className={`sidebar-item ${currentView === 'staff' ? 'active' : ''}`}
                onClick={() => setCurrentView('staff')}
              >
                <Users size={18} />
                직원 관리
              </button>

              <button
                className={`sidebar-item ${currentView === 'password' ? 'active' : ''}`}
                onClick={() => setCurrentView('password')}
              >
                <Lock size={18} />
                비밀번호 변경
              </button>
            </nav>

            <div className="sidebar-footer">
              <button className="sidebar-item" onClick={handleLogout}>
                <LogOut size={18} />
                로그아웃
              </button>
            </div>
          </aside>

          {/* Main Workspace */}
          <main className="main-content">

            {/* 🔍 REAL-TIME DIAGNOSTIC TRACKER BANNER */}
            <div style={{ backgroundColor: '#0f172a', color: '#38bdf8', padding: '12px 18px', borderRadius: '8px', marginBottom: '16px', fontSize: '13px', border: '1px solid #0284c7', boxShadow: '0 4px 12px rgba(0,0,0,0.15)' }}>
              <div style={{ fontWeight: 'bold', color: '#ffffff', marginBottom: '6px', display: 'flex', justifyContent: 'space-between', alignItems: 'center' }}>
                <span>🔍 [실시간 상태 진단 모니터] 세션 & 담당자 상태 실시간 추적</span>
                <span style={{ color: '#c084fc', backgroundColor: '#3b0764', padding: '2px 8px', borderRadius: '4px', fontSize: '11px' }}>URL 경로: {window.location.pathname}</span>
              </div>
              <div style={{ display: 'grid', gridTemplateColumns: 'repeat(4, 1fr)', gap: '10px', fontSize: '12px', backgroundColor: '#1e293b', padding: '10px', borderRadius: '6px', border: '1px solid #334155' }}>
                <div>🔑 로그인계정: <strong style={{ color: '#facc15', fontSize: '13px' }}>{currentManager?.name || '미인증'}</strong></div>
                <div>🏢 접속팀소속: <strong style={{ color: '#4ade80', fontSize: '13px' }}>{currentManagerCountry} (Team ID: {currentManager?.teamId ?? '없음'})</strong></div>
                <div>🌐 브라우저URL국적: <strong style={{ color: '#f472b6', fontSize: '13px' }}>{pathCountry}</strong></div>
                <div>🛡️ 최고관리자여부: <strong style={{ color: (currentManager?.isAdmin || currentManager?.teamId === 1) ? '#4ade80' : '#f87171', fontSize: '13px' }}>{(currentManager?.isAdmin || currentManager?.teamId === 1) ? 'YES (슈퍼 관리자)' : 'NO (일반 담당자)'}</strong></div>
              </div>
            </div>

            {/* 1. Customer List View */}
            {currentView === 'customer' && (
              <CustomerListView
                setCurrentView={setCurrentView}
                searchQuery={searchQuery}
                setSearchQuery={setSearchQuery}
                isFilterModalOpen={isFilterModalOpen}
                setIsFilterModalOpen={setIsFilterModalOpen}
                selectedNationality={selectedNationality}
                setSelectedNationality={setSelectedNationality}
                selectedRefundStatus={selectedRefundStatus}
                setSelectedRefundStatus={setSelectedRefundStatus}
                selectedManager={selectedManager}
                setSelectedManager={setSelectedManager}
                filterVisaType={filterVisaType}
                setFilterVisaType={setFilterVisaType}
                filterCompanyName={filterCompanyName}
                setFilterCompanyName={setFilterCompanyName}
                filterBirthDate={filterBirthDate}
                setFilterBirthDate={setFilterBirthDate}
                filterForeignerNumber={filterForeignerNumber}
                setFilterForeignerNumber={setFilterForeignerNumber}
                filterRegDate={filterRegDate}
                setFilterRegDate={setFilterRegDate}
                filterBeforeDate={filterBeforeDate}
                setFilterBeforeDate={setFilterBeforeDate}
                filterMonthlyRent={filterMonthlyRent}
                setFilterMonthlyRent={setFilterMonthlyRent}
                isHometaxExcelSyncModalOpen={isHometaxExcelSyncModalOpen}
                setIsHometaxExcelSyncModalOpen={setIsHometaxExcelSyncModalOpen}
                isHometaxModalOpen={isHometaxModalOpen}
                setIsHometaxModalOpen={setIsHometaxModalOpen}
                filteredCustomers={filteredCustomers}
                displayedCustomers={displayedCustomers}
                totalPages={totalPages}
                availableTeamList={availableTeamList}
                availableManagerList={availableManagerList}
                nationalities={nationalities}
                refundStatuses={refundStatuses}
                selectedIds={selectedIds}
                currentPage={currentPage}
                setCurrentPage={setCurrentPage}
                selectedTab={selectedTab}
                setSelectedTab={setSelectedTab}
                countAll={tabCounts.all}
                countInProgress={tabCounts.inProgress}
                countFeeCompleted={tabCounts.feeCompleted}
                countNextYear={tabCounts.nextYear}
                handleResetFilters={handleResetFilters}
                handleResetAll={handleResetAll}
                handleOpenNewRegistration={handleOpenNewRegistration}
                handleDeleteCustomers={handleDeleteCustomers}
                handleExportExcel={handleExportExcel}
                handleDownloadHometaxFile={handleDownloadHometaxFile}
                handleOpenCustomerRegistration={handleOpenCustomerRegistration}
                handleSelectAll={handleSelectAll}
                handleSelectRow={handleSelectRow}
                handleInlineCountryChange={handleInlineCountryChange}
                handleInlineManagerChange={handleInlineManagerChange}
                handleSaveRow={handleSaveRow}
                tempInlineEdits={tempInlineEdits}
                isSuperAdmin={isSuperAdmin}
                onOpenGlobalSearch={(kw) => {
                  setGlobalSearchInitialKeyword(kw || '');
                  setIsGlobalCustomerSearchOpen(true);
                }}
              />
            )}

            {/* 2. Complex New Registration & Detail Page */}
            {currentView === 'registration' && (
              <RegistrationView
                regForm={regForm}
                setRegForm={setRegForm}
                selectedFeeRate={selectedFeeRate}
                invoiceLanguage={invoiceLanguage}
                setInvoiceLanguage={setInvoiceLanguage}
                contractLanguage={contractLanguage}
                setContractLanguage={setContractLanguage}
                nationalities={nationalities}
                visaTypes={visaTypes}
                bankList={bankList}
                refundStatuses={refundStatuses}
                submissionStatuses={submissionStatuses}
                dbManagers={dbManagers}
                availableManagerList={availableManagerList}
                showToast={showToast}
                setCurrentView={setCurrentView}
                handleResetAll={handleResetAll}
                handleSaveRegistration={handleSaveRegistration}
                updateDependentsCount={updateDependentsCount}
                handleSingleYearPdfUpload={handleSingleYearPdfUpload}
                handleFreelancerSingleYearPdfUpload={handleFreelancerSingleYearPdfUpload}
                handleBulkPdfUpload={handleBulkPdfUpload}
                handleReanalyzeYearPdf={handleReanalyzeYearPdf}
                handleDownloadPdf={handleDownloadPdf}
                triggerExcelDownload={triggerExcelDownload}
                triggerConsolidatedExcelDownload={triggerConsolidatedExcelDownload}
                triggerKoreanInvoiceDownload={triggerKoreanInvoiceDownload}
                onChangeRentInfo={onChangeRentInfo}
                onChangeRentFile={onChangeRentFile}
                consultMemos={consultMemos}
                setConsultMemos={setConsultMemos}
                setCustomers={updateCustomersLocally}
                handleSaveConsultInfo={handleSaveConsultInfo}
                targetYears={targetYears}
                handleAddYear={handleAddYear}
                handleRemoveYear={handleRemoveYear}
                handleFeeRateChange={handleFeeRateChange}
                handleRemoveFreelancerYear={handleRemoveFreelancerYear}
                getCombinedRefund={getCombinedRefund}
                youthTaxReductionInfo={youthTaxReductionInfo}
                isSuperAdmin={isSuperAdmin}
                currentManager={currentManager}
              />
            )}

            {/* 2. Dashboard & Analytics View */}
            {currentView === 'dashboard' && (
              <DashboardView
                dashYearFilter={dashYearFilter}
                setDashYearFilter={setDashYearFilter}
                dashMonthFilter={dashMonthFilter}
                setDashMonthFilter={setDashMonthFilter}
                customers={customers}
                selectedFeeRate={selectedFeeRate}
                showToast={showToast}
              />
            )}

            {/* 3. Staff Management View (Matching Screenshot 100% with Team & Manager Supabase Integration) */}
            {currentView === 'staff' && (
              <StaffManagementView
                dbTeams={dbTeams}
                dbManagers={dbManagers}
                managerPage={managerPage}
                setManagerPage={setManagerPage}
                managerItemsPerPage={managerItemsPerPage}
                isAddManagerModalOpen={isAddManagerModalOpen}
                setIsAddManagerModalOpen={setIsAddManagerModalOpen}
                newManagerData={newManagerData}
                setNewManagerData={setNewManagerData}
                handleCreateTeam={handleCreateTeam}
                handleDeleteTeam={handleDeleteTeam}
                handleUpdateManagerTeam={handleUpdateManagerTeam}
                handleApproveManager={handleApproveManager}
                handleDeleteManager={handleDeleteManager}
                handleSaveNewManager={handleSaveNewManager}
                formatKoreanDateTime={formatKoreanDateTime}
                onManagerUpdated={loadStaffData}
                showToast={showToast}
              />
            )}



            {currentView === 'contractManager' && (
              <ContractTemplateManagerView showToast={showToast} />
            )}

            {currentView === 'validator' && (
              <HometaxValidatorView />
            )}

            {currentView === 'password' && (
              <ChangePasswordView
                showToast={showToast}
                setCurrentView={setCurrentView}
              />
            )}

          </main>
        </div>
      )}

      {isHometaxExcelSyncModalOpen && (
        <HometaxExcelSyncModal
          onClose={() => setIsHometaxExcelSyncModalOpen(false)}
          showToast={showToast}
          onSyncCompleted={() => {
            window.location.reload();
          }}
        />
      )}

      {isHometaxModalOpen && (
        <div className="modal-backdrop" style={{ position: 'fixed', top: 0, left: 0, right: 0, bottom: 0, backgroundColor: 'rgba(15, 23, 42, 0.6)', display: 'flex', justifyContent: 'center', alignItems: 'center', zIndex: 9999, backdropFilter: 'blur(3px)' }} onClick={() => setIsHometaxModalOpen(false)}>
          <div className="modal-content" style={{ width: '480px', borderRadius: '12px', padding: '24px', backgroundColor: '#ffffff', boxShadow: '0 20px 25px -5px rgba(0, 0, 0, 0.2)', border: '1px solid #cbd5e1' }} onClick={(e) => e.stopPropagation()}>
            <div style={{ display: 'flex', justifyContent: 'space-between', alignItems: 'center', marginBottom: '16px', borderBottom: '1px solid #e2e8f0', paddingBottom: '12px' }}>
              <h3 style={{ margin: 0, fontSize: '17px', fontWeight: 700, color: '#0f172a', display: 'flex', alignItems: 'center', gap: '8px' }}>
                <span>📁</span> 국세청 홈택스 전산매체 파일 생성
              </h3>
              <button style={{ background: 'none', border: 'none', cursor: 'pointer', color: '#64748b', padding: '4px' }} onClick={() => setIsHometaxModalOpen(false)}><X size={20} /></button>
            </div>

            <p style={{ margin: '0 0 16px 0', fontSize: '13px', color: '#64748b', lineHeight: '1.4' }}>
              A레코드에 포함될 자료제출자(세무대리인)의 정보를 입력해 주세요. 입력된 정보는 브라우저에 저장됩니다.
            </p>

            <div style={{ display: 'flex', flexDirection: 'column', gap: '12px', maxHeight: '420px', overflowY: 'auto', paddingRight: '4px' }}>
              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', color: '#475569', marginBottom: '4px' }}>제출자 구분</label>
                  <select
                    className="form-control"
                    style={{ width: '100%', height: '36px', fontSize: '13px' }}
                    value={hometaxSubmitter.submitterType}
                    onChange={(e) => setHometaxSubmitter((prev: any) => ({ ...prev, submitterType: e.target.value }))}
                  >
                    <option value="1">1: 세무대리인</option>
                    <option value="2">2: 법인</option>
                    <option value="3">3: 개인</option>
                  </select>
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', color: '#475569', marginBottom: '4px' }}>귀속 연도</label>
                  <select
                    className="form-control"
                    style={{ width: '100%', height: '36px', fontSize: '13px' }}
                    value={hometaxSubmitter.targetYear}
                    onChange={(e) => setHometaxSubmitter((prev: any) => ({ ...prev, targetYear: e.target.value }))}
                  >
                    <option value="2025">2025년</option>
                    <option value="2024">2024년</option>
                    <option value="2023">2023년</option>
                    <option value="2022">2022년</option>
                  </select>
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', color: '#475569', marginBottom: '4px' }}>관할 세무서 코드</label>
                  <input
                    type="text"
                    className="form-control"
                    style={{ height: '36px', fontSize: '13px' }}
                    placeholder="예: 120 (종로)"
                    value={hometaxSubmitter.taxOfficeCode}
                    onChange={(e) => setHometaxSubmitter((prev: any) => ({ ...prev, taxOfficeCode: e.target.value }))}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', color: '#475569', marginBottom: '4px' }}>세무대리인 관리번호</label>
                  <input
                    type="text"
                    className="form-control"
                    style={{ height: '36px', fontSize: '13px' }}
                    placeholder="세무대리인인 경우 필수"
                    disabled={hometaxSubmitter.submitterType !== '1'}
                    value={hometaxSubmitter.agentNum}
                    onChange={(e) => setHometaxSubmitter((prev: any) => ({ ...prev, agentNum: e.target.value }))}
                  />
                </div>
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', color: '#475569', marginBottom: '4px' }}>홈택스 ID</label>
                  <input
                    type="text"
                    className="form-control"
                    style={{ height: '36px', fontSize: '13px' }}
                    placeholder="hometax_id"
                    value={hometaxSubmitter.hometaxId}
                    onChange={(e) => setHometaxSubmitter((prev: any) => ({ ...prev, hometaxId: e.target.value }))}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', color: '#475569', marginBottom: '4px' }}>사업자등록번호</label>
                  <input
                    type="text"
                    className="form-control"
                    style={{ height: '36px', fontSize: '13px' }}
                    placeholder="10자리 숫자"
                    value={hometaxSubmitter.bizNum}
                    onChange={(e) => setHometaxSubmitter((prev: any) => ({ ...prev, bizNum: e.target.value }))}
                  />
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', color: '#475569', marginBottom: '4px' }}>법인명 (상호)</label>
                <input
                  type="text"
                  className="form-control"
                  style={{ height: '36px', fontSize: '13px' }}
                  placeholder="예: 노벨세무법인"
                  value={hometaxSubmitter.companyName}
                  onChange={(e) => setHometaxSubmitter((prev: any) => ({ ...prev, companyName: e.target.value }))}
                />
              </div>

              <div style={{ display: 'grid', gridTemplateColumns: '1fr 1fr', gap: '12px' }}>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', color: '#475569', marginBottom: '4px' }}>담당자 부서</label>
                  <input
                    type="text"
                    className="form-control"
                    style={{ height: '36px', fontSize: '13px' }}
                    value={hometaxSubmitter.deptName}
                    onChange={(e) => setHometaxSubmitter((prev: any) => ({ ...prev, deptName: e.target.value }))}
                  />
                </div>
                <div>
                  <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', color: '#475569', marginBottom: '4px' }}>담당자 성명</label>
                  <input
                    type="text"
                    className="form-control"
                    style={{ height: '36px', fontSize: '13px' }}
                    value={hometaxSubmitter.managerName}
                    onChange={(e) => setHometaxSubmitter((prev: any) => ({ ...prev, managerName: e.target.value }))}
                  />
                </div>
              </div>

              <div>
                <label style={{ display: 'block', fontSize: '12px', fontWeight: 'bold', color: '#475569', marginBottom: '4px' }}>담당자 전화번호</label>
                <input
                  type="text"
                  className="form-control"
                  style={{ height: '36px', fontSize: '13px' }}
                  placeholder="예: 02-123-4567"
                  value={hometaxSubmitter.managerPhone}
                  onChange={(e) => setHometaxSubmitter((prev: any) => ({ ...prev, managerPhone: e.target.value }))}
                />
              </div>
            </div>

            <div style={{ display: 'flex', justifyContent: 'flex-end', gap: '8px', marginTop: '20px', borderTop: '1px solid #e2e8f0', paddingTop: '12px' }}>
              <button
                type="button"
                className="btn-cancel"
                style={{ padding: '8px 16px', fontSize: '13px' }}
                onClick={() => setIsHometaxModalOpen(false)}
              >
                취소
              </button>
              <button
                type="button"
                className="btn-submit"
                style={{ padding: '8px 18px', fontSize: '13px', backgroundColor: '#3b82f6', color: '#ffffff', border: 'none', borderRadius: '4px', cursor: 'pointer', fontWeight: 'bold' }}
                onClick={() => handleGenerateHometaxFile('wage')}
              >
                근로소득 파일 다운로드
              </button>
              <button
                type="button"
                className="btn-submit"
                style={{ padding: '8px 18px', fontSize: '13px', backgroundColor: '#10b981', color: '#ffffff', border: 'none', borderRadius: '4px', cursor: 'pointer', fontWeight: 'bold' }}
                onClick={() => handleGenerateHometaxFile('freelancer')}
              >
                사업소득(3.3%) 다운로드
              </button>
            </div>
          </div>
        </div>
      )}

      <SaveSyncStatusModal
        isOpen={saveSyncModalState.isOpen}
        status={saveSyncModalState.status}
        customerName={saveSyncModalState.customerName}
        isUpdate={saveSyncModalState.isUpdate}
        serial={saveSyncModalState.serial}
        errorMessage={saveSyncModalState.errorMessage}
        onConfirm={() => setSaveSyncModalState(prev => ({ ...prev, isOpen: false }))}
        onGoToList={() => {
          setSaveSyncModalState(prev => ({ ...prev, isOpen: false }));
          setCurrentView('customer');
        }}
      />

      <GlobalCustomerSearchModal
        isOpen={isGlobalCustomerSearchOpen}
        onClose={() => setIsGlobalCustomerSearchOpen(false)}
        currentManagerId={currentManager?.id}
        currentManagerName={currentManager?.name || '관리자'}
        currentManagerCountry={pathCountry && pathCountry !== 'ALL' ? pathCountry : '베트남'}
        isSuperAdmin={isSuperAdmin}
        initialKeyword={globalSearchInitialKeyword}
        onCustomerClaimed={(serial, newManagerName, targetCountry) => {
          updateCustomersLocally(prev =>
            prev.map(c =>
              c.id === serial
                ? {
                    ...c,
                    managerName: newManagerName,
                    managerId: currentManager?.id || c.managerId,
                    nationality: targetCountry,
                    managerCountry: targetCountry
                  }
                : c
            )
          );
          showToast(`고객(#${serial})의 담당자가 [${newManagerName}] 매니저로 배정되었습니다.`, 'success');
        }}
      />
    </>
  );
}

export default App;
