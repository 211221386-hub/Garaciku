import { useState, useCallback, useMemo } from 'react';
import { Alert, View, Text, StyleSheet, FlatList, TouchableOpacity, RefreshControl, useWindowDimensions } from 'react-native';
import { router, useFocusEffect } from 'expo-router';
import { Car as CarIcon, ChevronDown, ChevronUp, Plus, RefreshCw, Search, X } from 'lucide-react-native';
import { apiClient } from '@/lib/api';
import { Colors, Spacing, Typography, Radius } from '@/lib/theme';
import type { Car, CarStatusInfo } from '@/lib/types';
import { CarCard } from '@/components/CarCard';
import { EmptyState } from '@/components/EmptyState';
import { getSession } from '@/lib/auth';
import { DateField } from '@/components/DateField';
import { TimeField } from '@/components/TimeField';
import { formatDate } from '@/lib/format';
import {
  getCurrentAvailabilityRange,
  getFullDayAvailabilityRange,
  getTimedAvailabilityRange,
  getTodayWibDate,
  isValidAvailabilityRange,
  type AvailabilityRange,
} from '@/lib/vehicle-availability';

type AvailabilityFilter = {
  date: string;
  startTime: string;
  endTime: string;
};

function createDefaultAvailabilityFilter(): AvailabilityFilter {
  return { date: getTodayWibDate(), startTime: '', endTime: '' };
}

function getFilterRange(filter: AvailabilityFilter): AvailabilityRange | null {
  if (filter.date === getTodayWibDate()) return getCurrentAvailabilityRange();
  if (!filter.startTime && !filter.endTime) return getFullDayAvailabilityRange(filter.date);
  if (!filter.startTime || !filter.endTime) return null;
  return getTimedAvailabilityRange(filter.date, filter.startTime, filter.endTime);
}

function areFiltersEqual(first: AvailabilityFilter, second: AvailabilityFilter): boolean {
  return first.date === second.date
    && first.startTime === second.startTime
    && first.endTime === second.endTime;
}

export default function CarsScreen() {
  const [cars, setCars] = useState<Car[]>([]);
  const [carStatuses, setCarStatuses] = useState<Record<string, CarStatusInfo>>({});
  const [carFuelLevels, setCarFuelLevels] = useState<Record<string, number | null>>({});
  const [filterDraft, setFilterDraft] = useState(createDefaultAvailabilityFilter);
  const [appliedFilter, setAppliedFilter] = useState(createDefaultAvailabilityFilter);
  const [mobileFilterExpanded, setMobileFilterExpanded] = useState(false);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const { width } = useWindowDimensions();
  const isCompactScreen = width < 600;
  const filterExpanded = !isCompactScreen || mobileFilterExpanded;
  const isRestrictedRole = ![1, 2].includes(getSession()?.user.role ?? 4);
  const { date: selectedDate, startTime, endTime } = filterDraft;
  const isToday = selectedDate === getTodayWibDate();
  const appliedIsToday = appliedFilter.date === getTodayWibDate();
  const showBookingTimes = !appliedIsToday && !appliedFilter.startTime && !appliedFilter.endTime;
  const availabilityRange = useMemo(() => getFilterRange(appliedFilter), [appliedFilter]);
  const availabilityRangeValid = availabilityRange !== null && isValidAvailabilityRange(availabilityRange);
  const draftRange = useMemo(() => getFilterRange(filterDraft), [filterDraft]);
  const draftRangeValid = draftRange !== null && isValidAvailabilityRange(draftRange);
  const appliedFilterSummary = appliedIsToday
    ? 'Hari ini · kondisi saat ini'
    : !appliedFilter.startTime && !appliedFilter.endTime
      ? `${formatDate(appliedFilter.date)} · jadwal sepanjang hari`
      : `${formatDate(appliedFilter.date)} · ${appliedFilter.startTime}–${appliedFilter.endTime} WIB`;

  const fetchCars = useCallback(async () => {
    try {
      const data = await apiClient.cars.getAll();
      setCars(data);
      setLoading(false);

      setCarFuelLevels({});
      try {
        setCarFuelLevels(await apiClient.cars.getFuelLevels(data.map((car) => car.id)));
      } catch (fuelError) {
        console.error('Gagal memuat fuel akhir mobil.', fuelError);
        Alert.alert('Fuel mobil belum tersedia', fuelError instanceof Error ? fuelError.message : 'Terjadi kesalahan saat memuat fuel akhir mobil.');
      }

      if (!availabilityRangeValid || !availabilityRange) {
        setCarStatuses(Object.fromEntries(data.map((car) => [car.id, {
          status: 'Unknown' as const,
          renter_name: null,
          schedule_detail: null,
        }])));
        return;
      }

      try {
        const statusRange = appliedIsToday ? getCurrentAvailabilityRange() : availabilityRange;
        const statusResult = await apiClient.cars.getStatuses(data.map((car) => car.id), statusRange, {
          showBookingTimes,
          showNextSchedule: appliedIsToday,
        });
        setCarStatuses(statusResult.statuses);
        if (statusResult.warning) Alert.alert('Status mobil belum lengkap', statusResult.warning);
      } catch (statusError) {
        console.error('Gagal memuat status mobil.', statusError);
        setCarStatuses(Object.fromEntries(data
          .map((car) => [car.id, {
            status: car.operational_status === 'inactive'
              ? 'Inactive' as const
              : car.operational_status === 'under_maintenance' ? 'Under Maintenance' as const : 'Unknown' as const,
            renter_name: null,
            schedule_detail: null,
          }])));
        Alert.alert('Gagal memuat status mobil', statusError instanceof Error ? statusError.message : 'Terjadi kesalahan saat memuat status unit.');
      }
    } catch (error) {
      console.error('Error fetching cars:', error);
      setCars([]);
    } finally {
      setLoading(false);
      setRefreshing(false);
    }
  }, [appliedIsToday, availabilityRange, availabilityRangeValid, showBookingTimes]);

  useFocusEffect(
    useCallback(() => {
      fetchCars();
    }, [fetchCars])
  );

  const onRefresh = () => {
    setRefreshing(true);
    fetchCars();
  };
  const updateAvailabilityDate = (date: string) => {
    setFilterDraft({ date, startTime: '', endTime: '' });
  };
  const applyAvailabilityFilter = () => {
    if (!draftRangeValid) return;
    const nextFilter = { ...filterDraft };
    setMobileFilterExpanded(false);
    if (areFiltersEqual(nextFilter, appliedFilter)) {
      setRefreshing(true);
      fetchCars();
    } else {
      setAppliedFilter(nextFilter);
    }
  };
  const clearAvailabilityFilter = () => {
    const clearedFilter = createDefaultAvailabilityFilter();
    setFilterDraft(clearedFilter);
    setMobileFilterExpanded(false);
    if (areFiltersEqual(clearedFilter, appliedFilter)) {
      setRefreshing(true);
      fetchCars();
    } else {
      setAppliedFilter(clearedFilter);
    }
  };
  const carRows = Array.from({ length: Math.ceil(cars.length / 2) }, (_, index) =>
    cars.slice(index * 2, index * 2 + 2)
  );

  return (
    <View style={styles.container}>
      <View style={styles.header}>
        <View style={styles.headerTop}>
          <View>
            <Text style={styles.greeting}>Garasi Saya</Text>
            <Text style={styles.title}>List Mobil</Text>
          </View>
          <TouchableOpacity style={styles.refreshBtn} onPress={onRefresh} hitSlop={12}>
            <RefreshCw size={20} color={Colors.primary} strokeWidth={2.2} />
          </TouchableOpacity>
        </View>
      </View>

      <View style={styles.availabilityFilter}>
        {isCompactScreen && !filterExpanded ? (
          <TouchableOpacity
            style={styles.collapsedFilterHeader}
            onPress={() => setMobileFilterExpanded(true)}
            activeOpacity={0.75}
            accessibilityRole="button"
            accessibilityLabel={`Ubah filter ketersediaan. ${appliedFilterSummary}`}
          >
            <View style={styles.collapsedFilterText}>
              <Text style={[styles.filterTitle, styles.filterHeaderTitle]}>Ketersediaan unit</Text>
              <Text style={styles.appliedFilterSummary} numberOfLines={1}>{appliedFilterSummary}</Text>
            </View>
            <View style={styles.expandFilterAction}>
              <Text style={styles.expandFilterText}>Ubah filter</Text>
              <ChevronDown size={18} color={Colors.primary} strokeWidth={2.2} />
            </View>
          </TouchableOpacity>
        ) : (
          <>
            <View style={styles.expandedFilterHeader}>
              <Text style={[styles.filterTitle, styles.filterHeaderTitle]}>Cari ketersediaan unit</Text>
              {isCompactScreen ? (
                <TouchableOpacity
                  style={styles.collapseFilterAction}
                  onPress={() => setMobileFilterExpanded(false)}
                  activeOpacity={0.75}
                  accessibilityRole="button"
                  accessibilityLabel="Tutup filter"
                >
                  <ChevronUp size={20} color={Colors.primary} strokeWidth={2.2} />
                </TouchableOpacity>
              ) : null}
            </View>
            <DateField
              label="Tanggal pengecekan"
              value={selectedDate}
              onChange={updateAvailabilityDate}
              minimumDate={new Date()}
            />
            {!isToday ? (
              <View style={styles.timeRange}>
                <View style={styles.timeField}>
                  <TimeField
                    label="Jam mulai (opsional, WIB)"
                    value={startTime}
                    onChange={(value) => setFilterDraft((current) => ({ ...current, startTime: value }))}
                  />
                </View>
                <View style={styles.timeField}>
                  <TimeField
                    label="Jam selesai (opsional, WIB)"
                    value={endTime}
                    onChange={(value) => setFilterDraft((current) => ({ ...current, endTime: value }))}
                  />
                </View>
              </View>
            ) : null}
            <Text style={styles.filterHint}>
              {isToday
                ? 'Status menunjukkan kondisi unit saat ini. Jadwal pemakaian berikutnya ditampilkan terpisah.'
                : !startTime && !endTime
                  ? `Pilih rentang jam untuk mengecek ketersediaan pada ${formatDate(selectedDate)}. Jadwal booking hari itu akan ditampilkan selama jam belum dipilih.`
                  : !draftRangeValid
                    ? 'Isi kedua jam dan pastikan jam selesai setelah jam mulai.'
                    : `Menampilkan ketersediaan ${formatDate(selectedDate)} pukul ${startTime}–${endTime} WIB.`}
            </Text>
            <Text style={styles.filterActionHint}>Tekan Cari untuk menerapkan pilihan.</Text>
            <View style={styles.filterActions}>
              <TouchableOpacity
                style={[styles.searchButton, (!draftRangeValid || loading || refreshing) && styles.disabledFilterButton]}
                onPress={applyAvailabilityFilter}
                disabled={!draftRangeValid || loading || refreshing}
                activeOpacity={0.85}
              >
                <Search size={18} color={Colors.white} strokeWidth={2.2} />
                <Text style={styles.searchButtonText}>Cari</Text>
              </TouchableOpacity>
              <TouchableOpacity
                style={styles.clearButton}
                onPress={clearAvailabilityFilter}
                activeOpacity={0.85}
              >
                <X size={18} color={Colors.primary} strokeWidth={2.2} />
                <Text style={styles.clearButtonText}>Bersihkan filter</Text>
              </TouchableOpacity>
            </View>
          </>
        )}
      </View>

      <FlatList
        data={carRows}
        keyExtractor={(row) => row[0].id}
        contentContainerStyle={styles.list}
        refreshControl={<RefreshControl refreshing={refreshing} onRefresh={onRefresh} colors={[Colors.primary]} />}
        renderItem={({ item: row }) => (
          <View style={styles.carRow}>
            {row.map((car) => {
              const carStatus = carStatuses[car.id] ?? { status: 'Unknown' as const, renter_name: null, schedule_detail: null };
              const unavailableToUser = isRestrictedRole && (
                ['Booked', 'Delay', 'Under Maintenance', 'Unknown'].includes(carStatus.status)
              );
              return (
                <CarCard
                  key={car.id}
                  car={car}
                  onPress={() => router.push(`/car/${car.id}`)}
                  disabled={unavailableToUser}
                  statusLabel={carStatus.status}
                  statusDetail={carStatus.renter_name ? `Peminjam: ${carStatus.renter_name}` : null}
                  scheduleDetail={carStatus.schedule_detail}
                  fuelLevel={carFuelLevels[car.id]}
                />
              );
            })}
            {row.length === 1 ? <View style={styles.emptyCardSlot} /> : null}
          </View>
        )}
        ListEmptyComponent={
          !loading ? (
            <EmptyState
              icon={<CarIcon size={32} color={Colors.primary} strokeWidth={2} />}
              title="Belum ada mobil"
              subtitle="Tambahkan mobil pertama Anda untuk mulai melacak perawatan."
            />
          ) : null
        }
      />

      {!isRestrictedRole ? (
        <TouchableOpacity
          style={styles.fab}
          onPress={() => router.push('/car/add')}
          activeOpacity={0.85}
        >
          <Plus size={26} color={Colors.white} strokeWidth={2.6} />
        </TouchableOpacity>
      ) : null}
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: Colors.background,
  },
  header: {
    backgroundColor: Colors.primary,
    paddingTop: Spacing.xl + 18,
    paddingHorizontal: Spacing.lg,
    paddingBottom: Spacing.lg,
    borderBottomLeftRadius: Radius.xl,
    borderBottomRightRadius: Radius.xl,
  },
  headerTop: {
    flexDirection: 'row',
    alignItems: 'center',
    justifyContent: 'space-between',
  },
  availabilityFilter: {
    backgroundColor: Colors.white,
    marginHorizontal: Spacing.lg,
    marginTop: Spacing.md,
    padding: Spacing.md,
    borderRadius: Radius.lg,
    borderWidth: 1,
    borderColor: Colors.borderLight,
  },
  collapsedFilterHeader: { minHeight: 50, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between', gap: Spacing.sm },
  collapsedFilterText: { flex: 1 },
  appliedFilterSummary: { marginTop: 2, fontSize: Typography.sm, fontFamily: Typography.fontRegular, color: Colors.textSecondary },
  expandFilterAction: { flexDirection: 'row', alignItems: 'center', gap: Spacing.xs },
  expandFilterText: { color: Colors.primary, fontSize: Typography.sm, fontFamily: Typography.fontSemiBold },
  expandedFilterHeader: { minHeight: 30, flexDirection: 'row', alignItems: 'center', justifyContent: 'space-between' },
  collapseFilterAction: { width: 40, height: 40, alignItems: 'center', justifyContent: 'center' },
  filterTitle: { fontSize: Typography.base, fontFamily: Typography.fontSemiBold, color: Colors.textPrimary, marginBottom: Spacing.sm },
  filterHeaderTitle: { marginBottom: 0 },
  timeRange: { flexDirection: 'row', gap: Spacing.sm },
  timeField: { flex: 1 },
  filterHint: { fontSize: Typography.xs, fontFamily: Typography.fontRegular, color: Colors.textSecondary, marginBottom: Spacing.xs },
  filterActionHint: { fontSize: Typography.xs, fontFamily: Typography.fontMedium, color: Colors.primary, marginBottom: Spacing.xs },
  filterActions: { flexDirection: 'row', gap: Spacing.sm, marginTop: Spacing.xs },
  searchButton: { flex: 1, minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.xs, borderRadius: Radius.md, backgroundColor: Colors.primary },
  searchButtonText: { color: Colors.white, fontSize: Typography.sm, fontFamily: Typography.fontSemiBold },
  disabledFilterButton: { opacity: 0.5 },
  clearButton: { flex: 1, minHeight: 44, flexDirection: 'row', alignItems: 'center', justifyContent: 'center', gap: Spacing.xs, borderRadius: Radius.md, backgroundColor: Colors.surfaceAlt },
  clearButtonText: { color: Colors.primary, fontSize: Typography.sm, fontFamily: Typography.fontSemiBold },
  greeting: {
    fontSize: Typography.sm,
    fontFamily: Typography.fontMedium,
    color: Colors.primarySoft,
    marginBottom: 2,
  },
  title: {
    fontSize: Typography.xxxl,
    fontFamily: Typography.fontBold,
    color: Colors.white,
  },
  refreshBtn: {
    width: 44,
    height: 44,
    borderRadius: Radius.pill,
    backgroundColor: 'rgba(255,255,255,0.18)',
    alignItems: 'center',
    justifyContent: 'center',
  },
  list: {
    padding: Spacing.lg,
    paddingBottom: 100,
  },
  carRow: {
    flexDirection: 'row',
  },
  emptyCardSlot: {
    flex: 1,
    marginHorizontal: Spacing.xs,
  },
  fab: {
    position: 'absolute',
    right: Spacing.lg,
    bottom: Spacing.lg,
    width: 58,
    height: 58,
    borderRadius: Radius.pill,
    backgroundColor: Colors.primary,
    alignItems: 'center',
    justifyContent: 'center',
    shadowColor: Colors.primary,
    shadowOffset: { width: 0, height: 6 },
    shadowOpacity: 0.35,
    shadowRadius: 12,
    elevation: 8,
  },
});
