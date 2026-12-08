import { useCallback, useState } from 'react';
import { Alert, FlatList, RefreshControl, StyleSheet, Text, TextInput, TouchableOpacity, View } from 'react-native';
import { Check, ClipboardCheck, KeyRound, X } from 'lucide-react-native';
import { useFocusEffect } from 'expo-router';
import { apiClient } from '@/lib/api';
import { getSession } from '@/lib/auth';
import { differenceInCalendarDays, formatDate } from '@/lib/format';
import { Colors, Radius, Spacing, Typography } from '@/lib/theme';
import type { DailyNote, RentalRecord, RentalStatus } from '@/lib/types';
import { useApprovalCounts } from '@/lib/approval-counts';
import { InvestigationReturnActions } from '@/components/InvestigationReturnActions';
import { TransportationReturnActions } from '@/components/TransportationReturnActions';

type ApprovalRental = RentalRecord & { car_name: string };
type ApprovalInvestigation = DailyNote & { car_name: string };
type ApprovalQueueItem =
  | { kind: 'transportation'; item: ApprovalRental; vehicleName: string; plateNumber: string }
  | { kind: 'investigation'; item: ApprovalInvestigation; vehicleName: string; plateNumber: string };
const canApprove = () => [1, 2].includes(getSession()?.user.role ?? 0);
const isTransportationAwaitingHandover = (rental: RentalRecord) => rental.key_handover_required
  && !rental.key_handed_over_at
  && ['approved', 'active', 'overdue'].includes(rental.status);
const canCancelTransportation = (rental: RentalRecord, userId?: string) => rental.user_id === userId
  && !rental.key_handed_over_at
  && (rental.status === 'pending' || isTransportationAwaitingHandover(rental));
const isInvestigationAwaitingHandover = (note: DailyNote) => note.key_handover_required
  && !note.key_handed_over_at
  && note.status === 'active';
const canCancelInvestigation = (note: DailyNote, userId?: string) => note.created_by === userId
  && !note.key_handed_over_at
  && (note.status === 'pending_approval' || isInvestigationAwaitingHandover(note));
const investigationStatusConfig: Record<DailyNote['status'], { label: string; backgroundColor: string; color: string }> = {
  pending_approval: { label: 'Menunggu persetujuan', backgroundColor: '#FEF3C7', color: '#92400E' },
  active: { label: 'Disetujui', backgroundColor: '#DCFCE7', color: '#15803D' },
  completed: { label: 'Selesai', backgroundColor: Colors.surfaceAlt, color: Colors.textSecondary },
  rejected: { label: 'Ditolak', backgroundColor: '#FEE2E2', color: Colors.error },
  cancelled: { label: 'Dibatalkan', backgroundColor: '#FEE2E2', color: Colors.error },
};

const statusConfig: Record<RentalStatus, { label: string; backgroundColor: string; color: string }> = {
  pending: { label: 'Menunggu', backgroundColor: '#FEF3C7', color: '#92400E' },
  active: { label: 'Aktif', backgroundColor: Colors.primaryLight, color: Colors.primary },
  approved: { label: 'Disetujui', backgroundColor: '#DCFCE7', color: '#15803D' },
  overdue: { label: 'Lewat waktu', backgroundColor: '#FEE2E2', color: Colors.error },
  rejected: { label: 'Ditolak', backgroundColor: '#FEE2E2', color: Colors.error },
  returned: { label: 'Dikembalikan', backgroundColor: Colors.surfaceAlt, color: Colors.textSecondary },
  cancelled: { label: 'Dibatalkan', backgroundColor: '#FEE2E2', color: Colors.error },
  completed: { label: 'Selesai', backgroundColor: '#DCFCE7', color: '#15803D' },
};

export default function ApprovalScreen() {
  const { counts, error: countsError, refresh: refreshCounts } = useApprovalCounts();
  const [activeTab, setActiveTab] = useState<'transportation' | 'investigation'>('transportation');
  const [rentals, setRentals] = useState<ApprovalRental[]>([]);
  const [investigations, setInvestigations] = useState<ApprovalInvestigation[]>([]);
  const [cars, setCars] = useState<{ id: string; name: string; plate_number: string }[]>([]);
  const [selectedCars, setSelectedCars] = useState<Record<string, string>>({});
  const [refreshing, setRefreshing] = useState(false);
  const [decision, setDecision] = useState<{ rental: ApprovalRental; status: 'approved' | 'rejected'; rejectionComment: string } | null>(null);
  const [investigationDecision, setInvestigationDecision] = useState<{ note: ApprovalInvestigation; status: 'approved' | 'rejected'; rejectionComment: string } | null>(null);
  const [processingId, setProcessingId] = useState<string | null>(null);
  const [processingInvestigationId, setProcessingInvestigationId] = useState<string | null>(null);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [notificationError, setNotificationError] = useState<string | null>(null);
  const [handoverProcessingId, setHandoverProcessingId] = useState<string | null>(null);
  const [cancellation, setCancellation] = useState<{
    requestType: 'transportation' | 'investigation';
    requestId: string;
    requesterName: string;
    reason: string;
  } | null>(null);
  const [cancellationProcessing, setCancellationProcessing] = useState(false);

  const fetchApprovals = useCallback(async () => {
    try {
      const [rentalData, carData, investigationData] = await Promise.all([
        apiClient.rentals.getAll(),
        apiClient.cars.getAll(),
        apiClient.notes.getAll(),
      ]);
      setRentals(canApprove()
        ? rentalData.filter((rental) => ['pending', 'approved', 'active', 'overdue'].includes(rental.status))
        : rentalData);
      setInvestigations(canApprove()
        ? investigationData.filter((note) => note.status === 'pending_approval' || note.status === 'active')
        : investigationData);
      setCars(carData);
      setSelectedCars((current) => Object.fromEntries(rentalData.map((rental) => [rental.id, current[rental.id] ?? rental.car_id])));
      await refreshCounts();
    } catch (error) {
      Alert.alert('Gagal memuat approval', error instanceof Error ? error.message : 'Terjadi kesalahan.');
    } finally {
      setRefreshing(false);
    }
  }, [refreshCounts]);

  useFocusEffect(useCallback(() => { fetchApprovals(); }, [fetchApprovals]));

  const decide = async (rental: ApprovalRental, status: 'approved' | 'rejected', rejectionComment: string) => {
    const session = getSession();
    if (!session || ![1, 2].includes(session.user.role)) return;
    setProcessingId(rental.id);
    setErrorMessage(null);
    setNotificationError(null);
    try {
      const approvedCarId = selectedCars[rental.id] ?? rental.car_id;
      await apiClient.rentals.decideApproval(rental.id, {
        status,
        car_id: status === 'approved' ? approvedCarId : rental.car_id,
        approved_by: session.user.id,
        approved_at: new Date().toISOString(),
        rejection_comment: rejectionComment.trim(),
      });
      if (status === 'approved') {
        try {
          const approvedCar = cars.find((car) => car.id === approvedCarId);
          if (!approvedCar) throw new Error('Data mobil yang disetujui tidak ditemukan.');
          const endDate = rental.end_date ?? rental.start_date;
          await apiClient.rentals.notifyApproved({
            namaPemesan: rental.renter_name,
            emailPemesan: rental.renter_email,
            nomorTelepon: rental.renter_phone ?? '',
            jenisKendaraan: approvedCar.name,
            platNomor: approvedCar.plate_number,
            tanggalMulaiSewa: rental.start_date,
            tanggalSelesaiSewa: endDate,
            jumlahHariSewa: Math.max(1, differenceInCalendarDays(rental.start_date, endDate)),
          });
        } catch (error) {
          setNotificationError(`Transportation berhasil disetujui, tetapi notifikasi gagal dikirim: ${error instanceof Error ? error.message : 'Terjadi kesalahan.'}`);
        }
      }
      setDecision(null);
      await fetchApprovals();
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Terjadi kesalahan saat memproses approval.');
    } finally {
      setProcessingId(null);
    }
  };

  const confirmDecision = (rental: ApprovalRental, status: 'approved' | 'rejected') => {
    setErrorMessage(null);
    setDecision({ rental, status, rejectionComment: '' });
  };

  const reviewInvestigation = async (note: ApprovalInvestigation, status: 'approved' | 'rejected', rejectionComment: string) => {
    if (!canApprove()) return;
    setProcessingInvestigationId(note.id);
    setErrorMessage(null);
    try {
      const result = await apiClient.notes.review(note.id, status, rejectionComment.trim());
      if (result.notificationError) {
        setNotificationError(`Investigation berhasil disetujui, tetapi notifikasi gagal dikirim: ${result.notificationError}`);
      }
      setInvestigationDecision(null);
      await fetchApprovals();
    } catch (error) {
      setErrorMessage(error instanceof Error ? error.message : 'Terjadi kesalahan saat mereview Investigation.');
    } finally {
      setProcessingInvestigationId(null);
    }
  };

  const confirmKeyHandover = async (requestType: 'transportation' | 'investigation', requestId: string) => {
    setHandoverProcessingId(requestId);
    setNotificationError(null);
    try {
      await apiClient.requests.confirmKeyHandover(requestType, requestId);
      await fetchApprovals();
    } catch (error) {
      setNotificationError(error instanceof Error ? error.message : 'Gagal mencatat serah-terima kunci.');
    } finally {
      setHandoverProcessingId(null);
    }
  };

  const cancelRequest = async () => {
    if (!cancellation || cancellationProcessing) return;
    if (!cancellation.reason.trim() || cancellation.reason.trim().length > 500) return;
    setCancellationProcessing(true);
    setNotificationError(null);
    try {
      const result = await apiClient.requests.cancel(
        cancellation.requestType,
        cancellation.requestId,
        cancellation.reason.trim(),
      );
      setCancellation(null);
      setNotificationError(result.notificationError ?? null);
      await fetchApprovals();
    } catch (error) {
      setNotificationError(error instanceof Error ? error.message : 'Gagal membatalkan pengajuan.');
    } finally {
      setCancellationProcessing(false);
    }
  };

  const openCancellation = (requestType: 'transportation' | 'investigation', requestId: string, requesterName: string) => {
    setNotificationError(null);
    setCancellation({ requestType, requestId, requesterName, reason: '' });
  };

  const carsById = new Map(cars.map((car) => [car.id, car] as const));
  const approvalItems: ApprovalQueueItem[] = activeTab === 'transportation'
    ? rentals.map((item) => {
      const carId = item.status === 'pending' ? selectedCars[item.id] ?? item.car_id : item.car_id;
      const car = carsById.get(carId);
      return {
        kind: 'transportation' as const,
        item,
        vehicleName: car?.name || item.car_name || 'Mobil tidak diketahui',
        plateNumber: car?.plate_number || '',
      };
    })
    : investigations.map((item) => {
      const car = carsById.get(item.car_id);
      return {
        kind: 'investigation' as const,
        item,
        vehicleName: car?.name || item.car_name || 'Mobil tidak diketahui',
        plateNumber: car?.plate_number || '',
      };
    });
  approvalItems.sort((first, second) => second.item.start_date.localeCompare(first.item.start_date));
  const transportationCount = counts?.transportation ?? 0;
  const investigationCount = counts?.investigation ?? 0;

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <Text style={styles.greeting}>Persetujuan Transportation dan Investigation</Text>
        <Text style={styles.title}>{canApprove() ? 'Approval & Pengembalian' : `Riwayat ${activeTab === 'transportation' ? 'Transportation' : 'Investigation'}`}</Text>
      </View>
      {notificationError ? (
        <View style={styles.notificationError}>
          <Text style={styles.notificationErrorText}>{notificationError}</Text>
          <TouchableOpacity onPress={() => setNotificationError(null)} accessibilityLabel="Tutup pesan">
            <X size={18} color={Colors.error} />
          </TouchableOpacity>
        </View>
      ) : null}
      {countsError ? (
        <View style={styles.notificationError}>
          <Text style={styles.notificationErrorText}>Gagal memuat jumlah notifikasi: {countsError}</Text>
        </View>
      ) : null}
      <View style={styles.tabs}>
        <TouchableOpacity
          style={[styles.tab, activeTab === 'transportation' && styles.activeTab]}
          onPress={() => setActiveTab('transportation')}
        >
          <View style={styles.tabContent}>
            <Text style={[styles.tabText, activeTab === 'transportation' && styles.activeTabText]}>Transportation</Text>
            {transportationCount > 0 ? <View style={styles.tabBadge}><Text style={styles.tabBadgeText}>{transportationCount > 99 ? '99+' : transportationCount}</Text></View> : null}
          </View>
        </TouchableOpacity>
        <TouchableOpacity
          style={[styles.tab, activeTab === 'investigation' && styles.activeTab]}
          onPress={() => setActiveTab('investigation')}
        >
          <View style={styles.tabContent}>
            <Text style={[styles.tabText, activeTab === 'investigation' && styles.activeTabText]}>Investigation</Text>
            {investigationCount > 0 ? <View style={styles.tabBadge}><Text style={styles.tabBadgeText}>{investigationCount > 99 ? '99+' : investigationCount}</Text></View> : null}
          </View>
        </TouchableOpacity>
      </View>
      <FlatList
        data={approvalItems}
        keyExtractor={(entry) => `${entry.kind}-${entry.item.id}`}
        contentContainerStyle={styles.list}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={() => { setRefreshing(true); fetchApprovals(); }} colors={[Colors.primary]} />}
        renderItem={({ item: entry }) => entry.kind === 'transportation' ? (
          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <View style={styles.cardIdentity}>
                <View style={styles.icon}><ClipboardCheck size={18} color={Colors.primary} strokeWidth={2.2} /></View>
                <View style={styles.cardBody}>
                  <Text style={styles.name} numberOfLines={1} ellipsizeMode="tail">{entry.item.renter_name}</Text>
                  <Text style={styles.email} numberOfLines={1} ellipsizeMode="tail">{entry.item.renter_email}</Text>
                </View>
              </View>
              <View style={styles.cardBadges}>
                <View style={styles.typeBadge}><Text style={styles.typeBadgeText}>Transportation</Text></View>
                <View style={[styles.pending, { backgroundColor: isTransportationAwaitingHandover(entry.item) ? '#FEF3C7' : statusConfig[entry.item.status].backgroundColor }]}><Text style={[styles.pendingText, { color: isTransportationAwaitingHandover(entry.item) ? '#92400E' : statusConfig[entry.item.status].color }]}>{isTransportationAwaitingHandover(entry.item) ? 'Menunggu serah-terima kunci' : statusConfig[entry.item.status].label}</Text></View>
              </View>
            </View>
            <Text style={styles.meta}>{formatDate(entry.item.start_date)}{entry.item.end_date ? ` - ${formatDate(entry.item.end_date)}` : ''}</Text>
            <Text style={styles.vehicle}>{entry.vehicleName} · Plat: {entry.plateNumber || 'Tidak tersedia'}</Text>
            <Text style={styles.purpose}>{entry.item.purpose || 'Tanpa tujuan Transportation'}</Text>
            {entry.item.status === 'rejected' && entry.item.rejection_comment ? (
              <View style={styles.rejectionComment}>
                <Text style={styles.rejectionTitle}>Alasan penolakan</Text>
                <Text style={styles.rejectionText}>{entry.item.rejection_comment}</Text>
              </View>
            ) : null}
            {canApprove() && entry.item.status === 'pending' ? (
              <>
                <Text style={styles.label}>Mobil yang disetujui</Text>
                <View style={styles.carPicker}>
                  {cars.map((car) => {
                    const active = (selectedCars[entry.item.id] ?? entry.item.car_id) === car.id;
                    return <TouchableOpacity key={car.id} onPress={() => setSelectedCars((current) => ({ ...current, [entry.item.id]: car.id }))} style={[styles.carChip, active && styles.carChipActive]}><Text style={[styles.carChipText, active && styles.carChipTextActive]}>{car.name}</Text></TouchableOpacity>;
                  })}
                </View>
                <View style={styles.actions}>
                  <TouchableOpacity style={[styles.action, styles.reject]} onPress={() => confirmDecision(entry.item, 'rejected')}><X size={17} color={Colors.error} /><Text style={[styles.actionText, { color: Colors.error }]}>Tolak</Text></TouchableOpacity>
                  <TouchableOpacity style={[styles.action, styles.approve, processingId === entry.item.id && styles.actionDisabled]} onPress={() => confirmDecision(entry.item, 'approved')} disabled={processingId === entry.item.id}><Check size={17} color={Colors.white} /><Text style={[styles.actionText, { color: Colors.white }]}>{processingId === entry.item.id ? 'Memproses...' : 'Approve'}</Text></TouchableOpacity>
                </View>
              </>
            ) : entry.item.status === 'pending' ? (
              <>
                <Text style={styles.waiting}>Menunggu Admin memilih dan menyetujui mobil.</Text>
                {canCancelTransportation(entry.item, getSession()?.user.id) ? (
                  <TouchableOpacity
                    style={[styles.action, styles.reject, styles.lifecycleAction]}
                    onPress={() => openCancellation('transportation', entry.item.id, entry.item.renter_name)}
                  >
                    <X size={17} color={Colors.error} />
                    <Text style={[styles.actionText, { color: Colors.error }]}>Batalkan pengajuan</Text>
                  </TouchableOpacity>
                ) : null}
              </>
            ) : ['approved', 'active', 'overdue'].includes(entry.item.status) ? (
              isTransportationAwaitingHandover(entry.item) ? (
                <>
                  <Text style={styles.waiting}>Transportation disetujui dan jadwal unit ditahan. Tunggu sampai kunci benar-benar diserahkan kepada peminjam.</Text>
                  {canApprove() ? (
                    <TouchableOpacity
                      style={[styles.action, styles.approve, styles.lifecycleAction, handoverProcessingId === entry.item.id && styles.actionDisabled]}
                      onPress={() => { void confirmKeyHandover('transportation', entry.item.id); }}
                      disabled={handoverProcessingId === entry.item.id}
                    >
                      <KeyRound size={17} color={Colors.white} />
                      <Text style={[styles.actionText, { color: Colors.white }]}>{handoverProcessingId === entry.item.id ? 'Memproses...' : 'Konfirmasi kunci diserahkan'}</Text>
                    </TouchableOpacity>
                  ) : null}
                  {canCancelTransportation(entry.item, getSession()?.user.id) ? (
                    <TouchableOpacity
                      style={[styles.action, styles.reject, styles.lifecycleAction]}
                      onPress={() => openCancellation('transportation', entry.item.id, entry.item.renter_name)}
                    >
                      <X size={17} color={Colors.error} />
                      <Text style={[styles.actionText, { color: Colors.error }]}>Batalkan pengajuan</Text>
                    </TouchableOpacity>
                  ) : null}
                </>
              ) : (
                <>
                  <Text style={styles.waiting}>Transportation disetujui. Peminjam mengisi itinerary dan Admin mengonfirmasi penerimaan unit.</Text>
                  <TransportationReturnActions rental={entry.item} isAdmin={canApprove()} onUpdated={fetchApprovals} />
                </>
              )
            ) : entry.item.status === 'completed' ? (
              <>
                <Text style={styles.waiting}>Transportation selesai.</Text>
                <TransportationReturnActions rental={entry.item} isAdmin={false} onUpdated={fetchApprovals} />
              </>
            ) : entry.item.status === 'cancelled' ? (
              <>
                <Text style={styles.waiting}>Pengajuan Transportation dibatalkan.</Text>
                {entry.item.cancellation_reason ? <Text style={styles.rejectionText}>{entry.item.cancellation_reason}</Text> : null}
              </>
            ) : <Text style={styles.waiting}>Permintaan Anda ditolak.</Text>}
          </View>
        ) : (
          <View style={styles.card}>
            <View style={styles.cardHeader}>
              <View style={styles.cardIdentity}>
                <View style={styles.icon}><ClipboardCheck size={18} color={Colors.primary} strokeWidth={2.2} /></View>
                <View style={styles.cardBody}>
                  <Text style={styles.name} numberOfLines={1} ellipsizeMode="tail">{entry.item.created_name || 'Pengguna'}</Text>
                </View>
              </View>
              <View style={styles.cardBadges}>
                <View style={styles.typeBadge}><Text style={styles.typeBadgeText}>Investigation</Text></View>
                <View style={[styles.pending, { backgroundColor: isInvestigationAwaitingHandover(entry.item) ? '#FEF3C7' : investigationStatusConfig[entry.item.status].backgroundColor }]}>
                  <Text style={[styles.pendingText, { color: isInvestigationAwaitingHandover(entry.item) ? '#92400E' : investigationStatusConfig[entry.item.status].color }]}>{isInvestigationAwaitingHandover(entry.item) ? 'Menunggu serah-terima kunci' : investigationStatusConfig[entry.item.status].label}</Text>
                </View>
              </View>
            </View>
            <Text style={styles.meta}>{formatDate(entry.item.start_date)}{entry.item.end_date ? ` - ${formatDate(entry.item.end_date)}` : ''}</Text>
            <Text style={styles.vehicle}>{entry.vehicleName} · Plat: {entry.plateNumber || 'Tidak tersedia'}</Text>
            <Text style={styles.purpose}>{entry.item.content || entry.item.section || 'Investigation'}</Text>
            {entry.item.status === 'rejected' && entry.item.rejection_comment ? (
              <View style={styles.rejectionComment}>
                <Text style={styles.rejectionTitle}>Alasan penolakan</Text>
                <Text style={styles.rejectionText}>{entry.item.rejection_comment}</Text>
              </View>
            ) : null}
            {entry.item.detail ? <Text style={styles.waiting}>{entry.item.detail}</Text> : null}
            {canApprove() && entry.item.status === 'pending_approval' ? (
              <View style={styles.actions}>
                <TouchableOpacity
                  style={[styles.action, styles.reject]}
                  onPress={() => setInvestigationDecision({ note: entry.item, status: 'rejected', rejectionComment: '' })}
                >
                  <X size={17} color={Colors.error} />
                  <Text style={[styles.actionText, { color: Colors.error }]}>Tolak</Text>
                </TouchableOpacity>
                <TouchableOpacity
                  style={[styles.action, styles.approve, processingInvestigationId === entry.item.id && styles.actionDisabled]}
                  onPress={() => setInvestigationDecision({ note: entry.item, status: 'approved', rejectionComment: '' })}
                  disabled={processingInvestigationId === entry.item.id}
                >
                  <Check size={17} color={Colors.white} />
                  <Text style={[styles.actionText, { color: Colors.white }]}>{processingInvestigationId === entry.item.id ? 'Memproses...' : 'Approve'}</Text>
                </TouchableOpacity>
              </View>
            ) : entry.item.status === 'active' && isInvestigationAwaitingHandover(entry.item) ? (
              <>
                <Text style={styles.waiting}>Investigation disetujui dan jadwal unit ditahan. Tunggu sampai kunci benar-benar diserahkan kepada peminjam.</Text>
                {canApprove() ? (
                  <TouchableOpacity
                    style={[styles.action, styles.approve, styles.lifecycleAction, handoverProcessingId === entry.item.id && styles.actionDisabled]}
                    onPress={() => { void confirmKeyHandover('investigation', entry.item.id); }}
                    disabled={handoverProcessingId === entry.item.id}
                  >
                    <KeyRound size={17} color={Colors.white} />
                    <Text style={[styles.actionText, { color: Colors.white }]}>{handoverProcessingId === entry.item.id ? 'Memproses...' : 'Konfirmasi kunci diserahkan'}</Text>
                  </TouchableOpacity>
                ) : null}
                {canCancelInvestigation(entry.item, getSession()?.user.id) ? (
                  <TouchableOpacity
                    style={[styles.action, styles.reject, styles.lifecycleAction]}
                    onPress={() => openCancellation('investigation', entry.item.id, entry.item.created_name || 'Pengguna')}
                  >
                    <X size={17} color={Colors.error} />
                    <Text style={[styles.actionText, { color: Colors.error }]}>Batalkan pengajuan</Text>
                  </TouchableOpacity>
                ) : null}
              </>
            ) : entry.item.status === 'active' ? (
              <InvestigationReturnActions note={entry.item} isAdmin={canApprove()} onUpdated={fetchApprovals} />
            ) : (
              <>
                <Text style={styles.waiting}>
                  {entry.item.status === 'pending_approval' ? 'Menunggu persetujuan Admin.' : entry.item.status === 'completed' ? 'Investigation selesai.' : entry.item.status === 'cancelled' ? 'Pengajuan Investigation dibatalkan.' : 'Pengajuan Investigation ditolak.'}
                </Text>
                {entry.item.status === 'pending_approval' && canCancelInvestigation(entry.item, getSession()?.user.id) ? (
                  <TouchableOpacity
                    style={[styles.action, styles.reject, styles.lifecycleAction]}
                    onPress={() => openCancellation('investigation', entry.item.id, entry.item.created_name || 'Pengguna')}
                  >
                    <X size={17} color={Colors.error} />
                    <Text style={[styles.actionText, { color: Colors.error }]}>Batalkan pengajuan</Text>
                  </TouchableOpacity>
                ) : null}
                {entry.item.status === 'cancelled' && entry.item.cancellation_reason ? (
                  <Text style={styles.rejectionText}>{entry.item.cancellation_reason}</Text>
                ) : null}
              </>
            )}
          </View>
        )}
        ListEmptyComponent={(
          <View style={styles.emptyList}>
            <ClipboardCheck size={22} color={Colors.primary} strokeWidth={2} />
            <Text style={styles.emptyTitle}>{activeTab === 'investigation'
              ? canApprove() ? 'Tidak ada Investigation yang menunggu approval atau pengembalian.' : 'Belum ada riwayat Investigation.'
              : canApprove() ? 'Tidak ada Transportation yang menunggu approval atau pengembalian.' : 'Belum ada riwayat Transportation.'}</Text>
            {canApprove() ? <Text style={styles.emptySubtitle}>Permintaan baru dan pengembalian yang masih aktif akan muncul di sini.</Text> : null}
          </View>
        )}
      />
      {cancellation ? (
        <View style={styles.modalOverlay}>
          <View style={styles.confirmModal}>
            <View style={[styles.confirmIcon, styles.rejectIcon]}>
              <X size={24} color={Colors.error} strokeWidth={2.5} />
            </View>
            <Text style={styles.confirmTitle}>Batalkan pengajuan?</Text>
            <Text style={styles.confirmMessage}>
              {cancellation.requestType === 'transportation' ? 'Transportation' : 'Investigation'} dari {cancellation.requesterName} akan langsung dibatalkan dan jadwal unit dibebaskan. Pembatalan tidak dapat diurungkan.
            </Text>
            <View style={styles.rejectionInput}>
              <Text style={styles.rejectionInputLabel}>Alasan pembatalan* (maks. 500 karakter)</Text>
              <TextInput
                value={cancellation.reason}
                onChangeText={(reason) => setCancellation((current) => current ? { ...current, reason } : current)}
                placeholder="Jelaskan alasan pembatalan"
                placeholderTextColor={Colors.textTertiary}
                maxLength={500}
                multiline
                style={styles.rejectionTextInput}
              />
            </View>
            <View style={styles.confirmActions}>
              <TouchableOpacity
                style={[styles.confirmButton, styles.cancelButton]}
                onPress={() => setCancellation(null)}
                disabled={cancellationProcessing}
              >
                <Text style={styles.cancelButtonText}>Kembali</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={[styles.confirmButton, styles.reject, (!cancellation.reason.trim() || cancellationProcessing) && styles.actionDisabled]}
                onPress={() => { void cancelRequest(); }}
                disabled={!cancellation.reason.trim() || cancellationProcessing}
              >
                <Text style={[styles.actionText, { color: Colors.error }]}>
                  {cancellationProcessing ? 'Memproses...' : 'Batalkan'}
                </Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      ) : null}
      {decision ? (
        <View style={styles.modalOverlay}>
          <View style={styles.confirmModal}>
            <View style={[styles.confirmIcon, decision.status === 'rejected' && styles.rejectIcon]}>
              {decision.status === 'approved' ? <Check size={24} color={Colors.primary} strokeWidth={2.5} /> : <X size={24} color={Colors.error} strokeWidth={2.5} />}
            </View>
            <Text style={styles.confirmTitle}>{decision.status === 'approved' ? 'Setujui Transportation?' : 'Tolak Transportation?'}</Text>
            <Text style={styles.confirmMessage}>{decision.status === 'approved' ? 'Permintaan' : 'Permintaan'} {decision.rental.renter_name} akan {decision.status === 'approved' ? 'disetujui' : 'ditolak'}.</Text>
            {decision.status === 'rejected' ? (
              <View style={styles.rejectionInput}>
                <Text style={styles.rejectionInputLabel}>Alasan penolakan* (maks. 500 karakter)</Text>
                <TextInput
                  value={decision.rejectionComment}
                  onChangeText={(rejectionComment) => setDecision((current) => current ? { ...current, rejectionComment } : current)}
                  placeholder="Jelaskan alasan penolakan kepada peminjam"
                  placeholderTextColor={Colors.textTertiary}
                  maxLength={500}
                  multiline
                  style={styles.rejectionTextInput}
                />
              </View>
            ) : null}
            <View style={styles.confirmActions}>
              <TouchableOpacity style={[styles.confirmButton, styles.cancelButton]} onPress={() => setDecision(null)}><Text style={styles.cancelButtonText}>Batal</Text></TouchableOpacity>
              <TouchableOpacity style={[styles.confirmButton, decision.status === 'approved' ? styles.approve : styles.reject, (processingId === decision.rental.id || (decision.status === 'rejected' && !decision.rejectionComment.trim())) && styles.actionDisabled]} disabled={processingId === decision.rental.id || (decision.status === 'rejected' && !decision.rejectionComment.trim())} onPress={() => { void decide(decision.rental, decision.status, decision.rejectionComment); }}><Text style={[styles.actionText, { color: decision.status === 'approved' ? Colors.white : Colors.error }]}>{processingId === decision.rental.id ? 'Memproses...' : decision.status === 'approved' ? 'Approve' : 'Tolak'}</Text></TouchableOpacity>
            </View>
          </View>
        </View>
      ) : null}
      {investigationDecision ? (
        <View style={styles.modalOverlay}>
          <View style={styles.confirmModal}>
            <View style={[styles.confirmIcon, investigationDecision.status === 'rejected' && styles.rejectIcon]}>
              {investigationDecision.status === 'approved' ? <Check size={24} color={Colors.primary} strokeWidth={2.5} /> : <X size={24} color={Colors.error} strokeWidth={2.5} />}
            </View>
            <Text style={styles.confirmTitle}>{investigationDecision.status === 'approved' ? 'Setujui Investigation?' : 'Tolak Investigation?'}</Text>
            <Text style={styles.confirmMessage}>Investigation dari {investigationDecision.note.created_name || 'pengguna'} akan {investigationDecision.status === 'approved' ? 'disetujui' : 'ditolak'}.</Text>
            {investigationDecision.status === 'rejected' ? (
              <View style={styles.rejectionInput}>
                <Text style={styles.rejectionInputLabel}>Alasan penolakan* (maks. 500 karakter)</Text>
                <TextInput
                  value={investigationDecision.rejectionComment}
                  onChangeText={(rejectionComment) => setInvestigationDecision((current) => current ? { ...current, rejectionComment } : current)}
                  placeholder="Jelaskan alasan penolakan kepada peminjam"
                  placeholderTextColor={Colors.textTertiary}
                  maxLength={500}
                  multiline
                  style={styles.rejectionTextInput}
                />
              </View>
            ) : null}
            <View style={styles.confirmActions}>
              <TouchableOpacity style={[styles.confirmButton, styles.cancelButton]} onPress={() => setInvestigationDecision(null)}><Text style={styles.cancelButtonText}>Batal</Text></TouchableOpacity>
              <TouchableOpacity
                style={[styles.confirmButton, investigationDecision.status === 'approved' ? styles.approve : styles.reject, (processingInvestigationId === investigationDecision.note.id || (investigationDecision.status === 'rejected' && !investigationDecision.rejectionComment.trim())) && styles.actionDisabled]}
                onPress={() => { void reviewInvestigation(investigationDecision.note, investigationDecision.status, investigationDecision.rejectionComment); }}
                disabled={processingInvestigationId === investigationDecision.note.id || (investigationDecision.status === 'rejected' && !investigationDecision.rejectionComment.trim())}
              >
                <Text style={[styles.actionText, { color: investigationDecision.status === 'approved' ? Colors.white : Colors.error }]}>{processingInvestigationId === investigationDecision.note.id ? 'Memproses...' : investigationDecision.status === 'approved' ? 'Approve' : 'Tolak'}</Text>
              </TouchableOpacity>
            </View>
          </View>
        </View>
      ) : null}
      {errorMessage ? (
        <View style={styles.modalOverlay}>
          <View style={styles.confirmModal}>
            <Text style={styles.confirmTitle}>Approval gagal</Text>
            <Text style={styles.confirmMessage}>{errorMessage}</Text>
            <TouchableOpacity style={[styles.confirmButton, styles.approve, styles.errorClose]} onPress={() => setErrorMessage(null)}><Text style={[styles.actionText, { color: Colors.white }]}>Tutup</Text></TouchableOpacity>
          </View>
        </View>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: { flex: 1, backgroundColor: Colors.background },
  header: { backgroundColor: Colors.primary, paddingTop: Spacing.xl + 18, paddingHorizontal: Spacing.lg, paddingBottom: Spacing.lg, borderBottomLeftRadius: Radius.xl, borderBottomRightRadius: Radius.xl },
  greeting: { fontSize: Typography.sm, fontFamily: Typography.fontMedium, color: Colors.primarySoft, marginBottom: 2 },
  title: { fontSize: Typography.xxxl, fontFamily: Typography.fontBold, color: Colors.white },
  notificationError: { flexDirection: 'row', alignItems: 'center', gap: Spacing.sm, marginHorizontal: Spacing.lg, marginTop: Spacing.md, padding: Spacing.md, borderRadius: Radius.md, backgroundColor: '#FEE2E2' },
  notificationErrorText: { flex: 1, fontSize: Typography.sm, fontFamily: Typography.fontMedium, color: Colors.error, lineHeight: 20 },
  tabs: { flexDirection: 'row', marginHorizontal: Spacing.lg, marginTop: Spacing.md, padding: 4, borderRadius: Radius.lg, backgroundColor: Colors.surfaceAlt },
  tab: { flex: 1, minHeight: 44, alignItems: 'center', justifyContent: 'center', borderRadius: Radius.md },
  activeTab: { backgroundColor: Colors.white },
  tabContent: { width: '100%', flexDirection: 'row', alignItems: 'center', justifyContent: 'center' },
  tabText: { fontSize: Typography.sm, fontFamily: Typography.fontMedium, color: Colors.textSecondary },
  activeTabText: { color: Colors.primary, fontFamily: Typography.fontSemiBold },
  tabBadge: { position: 'absolute', right: Spacing.xs, minWidth: 20, height: 20, paddingHorizontal: 5, borderRadius: Radius.pill, backgroundColor: Colors.error, alignItems: 'center', justifyContent: 'center' },
  tabBadgeText: { color: Colors.white, fontSize: 10, fontFamily: Typography.fontBold },
  list: { padding: Spacing.lg, paddingBottom: 100 },
  emptyList: { alignItems: 'center', paddingVertical: Spacing.sm, paddingHorizontal: Spacing.md, gap: Spacing.xs },
  emptyTitle: { fontSize: Typography.sm, fontFamily: Typography.fontMedium, color: Colors.textPrimary, textAlign: 'center' },
  emptySubtitle: { fontSize: Typography.xs, fontFamily: Typography.fontRegular, color: Colors.textSecondary, textAlign: 'center' },
  card: { backgroundColor: Colors.white, borderRadius: Radius.lg, padding: Spacing.md, marginBottom: Spacing.sm, borderWidth: 1, borderColor: Colors.borderLight },
  cardHeader: { width: '100%', flexDirection: 'column', alignItems: 'stretch', gap: Spacing.sm },
  cardIdentity: { width: '100%', alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center' },
  cardBadges: { width: '100%', alignSelf: 'stretch', flexDirection: 'row', alignItems: 'center', flexWrap: 'wrap', gap: Spacing.xs },
  icon: { width: 38, height: 38, borderRadius: Radius.md, backgroundColor: Colors.primaryLight, alignItems: 'center', justifyContent: 'center', marginRight: Spacing.sm },
  cardBody: { flex: 1, flexBasis: 0, minWidth: 0 },
  name: { width: '100%', flexShrink: 1, fontSize: Typography.base, fontFamily: Typography.fontSemiBold, color: Colors.textPrimary },
  email: { width: '100%', flexShrink: 1, fontSize: Typography.xs, fontFamily: Typography.fontRegular, color: Colors.textSecondary, marginTop: 2 },
  pending: { backgroundColor: '#FEF3C7', borderRadius: Radius.pill, paddingHorizontal: Spacing.sm, paddingVertical: 4, flexShrink: 1 },
  pendingText: { color: '#92400E', fontSize: Typography.xs, fontFamily: Typography.fontSemiBold },
  typeBadge: { backgroundColor: Colors.primaryLight, borderRadius: Radius.pill, paddingHorizontal: Spacing.sm, paddingVertical: 4 },
  typeBadgeText: { color: Colors.primary, fontSize: Typography.xs, fontFamily: Typography.fontSemiBold },
  meta: { fontSize: Typography.sm, fontFamily: Typography.fontRegular, color: Colors.textTertiary, marginTop: Spacing.md },
  vehicle: { fontSize: Typography.sm, fontFamily: Typography.fontMedium, color: Colors.textSecondary, marginTop: Spacing.xs },
  purpose: { fontSize: Typography.sm, fontFamily: Typography.fontMedium, color: Colors.textPrimary, marginTop: Spacing.xs },
  rejectionComment: { marginTop: Spacing.sm, padding: Spacing.sm, borderRadius: Radius.md, backgroundColor: '#FEF2F2', borderWidth: 1, borderColor: '#FECACA' },
  rejectionTitle: { color: Colors.error, fontSize: Typography.xs, fontFamily: Typography.fontSemiBold, marginBottom: 2 },
  rejectionText: { color: Colors.textPrimary, fontSize: Typography.sm, fontFamily: Typography.fontRegular, lineHeight: 20 },
  label: { fontSize: Typography.sm, fontFamily: Typography.fontMedium, color: Colors.textSecondary, marginTop: Spacing.md, marginBottom: Spacing.xs },
  carPicker: { flexDirection: 'row', flexWrap: 'wrap', gap: Spacing.xs },
  carChip: { paddingHorizontal: Spacing.sm, paddingVertical: Spacing.xs, borderRadius: Radius.pill, backgroundColor: Colors.surfaceAlt },
  carChipActive: { backgroundColor: Colors.primary },
  carChipText: { fontSize: Typography.xs, fontFamily: Typography.fontMedium, color: Colors.textSecondary },
  carChipTextActive: { color: Colors.white },
  actions: { flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.md },
  lifecycleAction: { marginTop: Spacing.sm, paddingHorizontal: Spacing.sm },
  action: { flex: 1, minHeight: 44, borderRadius: Radius.md, alignItems: 'center', justifyContent: 'center', flexDirection: 'row', gap: Spacing.xs },
  reject: { backgroundColor: '#FEE2E2' },
  approve: { backgroundColor: Colors.primary },
  actionText: { fontSize: Typography.sm, fontFamily: Typography.fontSemiBold },
  waiting: { fontSize: Typography.sm, fontFamily: Typography.fontRegular, color: Colors.textSecondary, marginTop: Spacing.md, lineHeight: 20 },
  actionDisabled: { opacity: 0.6 },
  modalOverlay: { position: 'absolute', top: 0, right: 0, bottom: 0, left: 0, backgroundColor: 'rgba(0,0,0,0.45)', alignItems: 'center', justifyContent: 'center', padding: Spacing.lg },
  confirmModal: { width: '100%', maxWidth: 430, backgroundColor: Colors.white, borderRadius: Radius.xl, padding: Spacing.xl, alignItems: 'center', elevation: 12 },
  confirmIcon: { width: 52, height: 52, borderRadius: Radius.pill, backgroundColor: '#DCFCE7', alignItems: 'center', justifyContent: 'center', marginBottom: Spacing.md },
  rejectIcon: { backgroundColor: '#FEE2E2' },
  confirmTitle: { fontSize: Typography.xl, fontFamily: Typography.fontBold, color: Colors.textPrimary, textAlign: 'center' },
  confirmMessage: { fontSize: Typography.sm, fontFamily: Typography.fontRegular, color: Colors.textSecondary, lineHeight: 21, textAlign: 'center', marginTop: Spacing.sm },
  rejectionInput: { width: '100%', marginTop: Spacing.md, alignSelf: 'stretch' },
  rejectionInputLabel: { color: Colors.textSecondary, fontSize: Typography.sm, fontFamily: Typography.fontMedium, marginBottom: Spacing.xs },
  rejectionTextInput: { minHeight: 92, borderWidth: 1, borderColor: Colors.border, borderRadius: Radius.md, paddingHorizontal: Spacing.md, paddingVertical: Spacing.sm, color: Colors.textPrimary, backgroundColor: Colors.surface, fontSize: Typography.sm, fontFamily: Typography.fontRegular, textAlignVertical: 'top' },
  confirmActions: { flexDirection: 'row', gap: Spacing.sm, width: '100%', marginTop: Spacing.lg },
  confirmButton: { flex: 1, minHeight: 48, borderRadius: Radius.md, alignItems: 'center', justifyContent: 'center' },
  cancelButton: { backgroundColor: Colors.surfaceAlt },
  errorClose: { flex: 0, width: '100%', marginTop: Spacing.lg },
  cancelButtonText: { color: Colors.textPrimary, fontSize: Typography.sm, fontFamily: Typography.fontSemiBold },
});