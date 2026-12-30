import { useAddressOptions } from "./use-address-options";
import { useState, useEffect, useRef } from "react";
import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useForm } from "react-hook-form";
import { zodResolver } from "@hookform/resolvers/zod";
import { z } from "zod";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select";
import { Slider } from "@/components/ui/slider";
import { Form, FormControl, FormField, FormItem, FormLabel, FormMessage } from "@/components/ui/form";
import { Loader2, SlidersHorizontal, ChevronDown, ChevronUp } from "lucide-react";
import { apiRequest } from "@/lib/queryClient";
import { useToast } from "@/hooks/use-toast";
import { insertAttractionPointSchema } from "@shared/schema";
import {
  searchAddress,
  geocodeAddress,
  reverseGeocode,
  type GeocodeResult,
} from "@/lib/map-utils";
import { getUserId } from "@/lib/user-id";
import { track } from "@/lib/track";
import { POINT_TYPES, getPointType, TRANSPORT_CHOICES } from "@/lib/point-types";

const formSchema = insertAttractionPointSchema.extend({
  address: z.string().trim().min(1, "Введите адрес или выберите точку на карте").max(500, "Сократите адрес до 500 символов"),
  type: z.enum(["work", "study", "fitness", "hobby", "family", "shopping", "other"]),
  travelTimeMinutes: z.number().min(10).max(60),
  arrivalHour: z.number().min(0).max(23),
  transport: z.enum(["public_transport", "driving", "walking"]),
});

type FormData = z.infer<typeof formSchema>;

// The submit button is rendered by ControlPanel in the panel footer (outside
// the scroll area, so it can never be scrolled out of view) and linked to this
// form by id.
export const FORM_ID = "add-place-form";

interface AttractionPointFormProps {
  selectedPoint: {lat: number, lng: number} | null;
  onClearSelectedPoint: () => void;
  onPointSelected: (lat: number, lng: number) => void;
  onAdded: () => void;
  /** Lets the footer button reflect the in-flight state. */
  onPendingChange?: (pending: boolean) => void;
}

// Every hour from 07:00 to 23:00.
const arrivalHourOptions = Array.from({ length: 17 }, (_, i) => {
  const hour = i + 7;
  return { value: hour, label: `${String(hour).padStart(2, "0")}:00` };
});

const DEFAULT_TYPE = "work";

export function AttractionPointForm({ selectedPoint, onClearSelectedPoint, onPointSelected, onAdded, onPendingChange }: AttractionPointFormProps) {
  const [travelTime, setTravelTime] = useState([getPointType(DEFAULT_TYPE).defaultMinutes]);
  const [address, setAddress] = useState("");
  const [suggestions, setSuggestions] = useState<GeocodeResult[]>([]);
  const submitting = useRef(false);
  const [pending,setPending] = useState(false);
  const [isSearching, setIsSearching] = useState(false);
  const [showAdvanced, setShowAdvanced] = useState(false);
  // True once coordinates have been resolved (via suggestion or map click).
  const [hasCoords, setHasCoords] = useState(false);
  // Skip the debounced search when we set the address programmatically.
  const skipSearchRef = useRef(false);
  // Skip reverse-geocoding when the map point came from a picked suggestion
  // (we already have its address and don't want to overwrite it).
  const suppressReverseRef = useRef(false);
  const { toast } = useToast();
  const queryClient = useQueryClient();

  const form = useForm<FormData>({
    resolver: zodResolver(formSchema),
    defaultValues: {
      userId: getUserId(),
      type: DEFAULT_TYPE,
      // There is no name field in the UI — the name is the type's label. It is
      // kept in sync here rather than filled in at submit time, because an
      // empty value fails validation and react-hook-form then refuses to
      // submit without ever reaching the submit handler.
      name: getPointType(DEFAULT_TYPE).name,
      address: "",
      latitude: 55.7558,
      longitude: 37.6176,
      travelTimeMinutes: getPointType(DEFAULT_TYPE).defaultMinutes,
      arrivalHour: getPointType(DEFAULT_TYPE).defaultArrivalHour,
      transport: "public_transport",
    },
  });

  const arrivalHour = form.watch("arrivalHour");
  const menu = useAddressOptions(suggestions, item=>selectSuggestion(item));

  const createPointMutation = useMutation({
    mutationFn: async (data: FormData) => {
      const response = await apiRequest("POST", "/api/attraction-points", data);
      return response.json();
    },
    onSuccess: () => {
      queryClient.invalidateQueries({ queryKey: ["/api/attraction-points"] });
      // Step 2 of the funnel: the visitor understood what to do and did it.
      track("place_added", { type: form.getValues("type") });

      form.reset();
      setAddress("");
      setSuggestions([]);
      menu.hide();
      setHasCoords(false);
      setShowAdvanced(false);
      setTravelTime([getPointType(DEFAULT_TYPE).defaultMinutes]);
      onClearSelectedPoint();
      onAdded();
      toast({
        title: "Место добавлено",
        description: "Зоны пересчитываются автоматически",
      });
    },
    onError: (error) => {
      let description = "Не удалось добавить точку притяжения";
      try {
        const {message} = JSON.parse(error.message.replace(/^\d+:\s*/, ""));
        if (typeof message === "string" && /[а-яё]/i.test(message)) description = message;
      } catch { /* Network errors may not be JSON. */ }
      toast({
        title: "Ошибка",
        description,
        variant: "destructive",
      });
    },
  });

  // Keep the footer button's label in sync with the request.
  useEffect(() => {
    onPendingChange?.(pending);
    return () => onPendingChange?.(false);
  }, [pending, onPendingChange]);

  // Reverse-geocode the coordinates when a point is picked on the map.
  useEffect(() => {
    if (!selectedPoint) return;

    // If this point came from a chosen suggestion, we already have its address.
    if (suppressReverseRef.current) {
      suppressReverseRef.current = false;
      return;
    }

    form.setValue("latitude", selectedPoint.lat);
    form.setValue("longitude", selectedPoint.lng);
    setHasCoords(true);

    const fallback = `${selectedPoint.lat.toFixed(4)}, ${selectedPoint.lng.toFixed(4)}`;
    skipSearchRef.current = true;
    setAddress(fallback);
    form.setValue("address", fallback, {shouldValidate:true});
    menu.hide();

    let active = true;
    reverseGeocode({ lat: selectedPoint.lat, lng: selectedPoint.lng }).then((readable) => {
      if (!active || form.getValues("address") !== fallback) return;
      skipSearchRef.current = true;
      setAddress(readable);
      form.setValue("address", readable);
    });
    return () => { active = false; };
  }, [selectedPoint]);

  // Debounced address autocomplete.
  useEffect(() => {
    setIsSearching(false);
    if (skipSearchRef.current) {
      skipSearchRef.current = false;
      return;
    }

    const query = address.trim();
    if (query.length < 3) {
      setSuggestions([]);
      menu.hide();
      return;
    }

    let active = true;
    setIsSearching(true);
    const timer = setTimeout(async () => {
      try {
        const results = await searchAddress(query);
        if (!active) return;
        setSuggestions(results);

      } catch {
        if (!active) return;
        setSuggestions([]);
        menu.hide();
      } finally {
        if (active) setIsSearching(false);
      }
    }, 500);

    return () => { active = false; clearTimeout(timer); };
  }, [address]);

  // Update form when the travel-time slider changes.
  useEffect(() => {
    form.setValue("travelTimeMinutes", travelTime[0]);
  }, [travelTime]);

  // When the type changes, apply that type's smart defaults for time and hour.
  const handleTypeChange = (value: string) => {
    form.setValue("type", value as FormData["type"]);
    const info = getPointType(value);
    form.setValue("name", info.name);
    setTravelTime([info.defaultMinutes]);
    form.setValue("arrivalHour", info.defaultArrivalHour);
  };

  const handleAddressChange = (value: string) => {
    setSuggestions([]);
    menu.show();
    setAddress(value);
    form.setValue("address", value, {shouldValidate:true});
    setHasCoords(false); // typing invalidates previously resolved coordinates
  };

  const selectSuggestion = (suggestion: GeocodeResult) => {
    skipSearchRef.current = true;
    suppressReverseRef.current = true;
    setAddress(suggestion.displayName);
    form.setValue("address", suggestion.displayName, {shouldValidate:true});
    form.setValue("latitude", suggestion.latitude);
    form.setValue("longitude", suggestion.longitude);
    setHasCoords(true);
    menu.hide();
    setSuggestions([]);
    // Show the point on the map right away.
    onPointSelected(suggestion.latitude, suggestion.longitude);
  };

  const onSubmit = async (data: FormData) => {
    if (submitting.current) return;
    submitting.current = true;
    setPending(true);
    try {
      if (!hasCoords) {
        const coords = await geocodeAddress(data.address).catch(() => null);
        if (!coords) {
          form.setError("address", {message:"Не удалось найти адрес. Уточните его или выберите точку на карте."});
          return;
        }
        if (form.getValues("address").trim() !== data.address) return;
        data.latitude = coords.lat;
        data.longitude = coords.lng;
      }
      await createPointMutation.mutateAsync(data).catch(() => undefined); // onError shows the reason
    } finally {
      submitting.current = false;
      setPending(false);
    }
  };

  return (
    <Form {...form}>
      <form
        id={FORM_ID}
        onSubmit={form.handleSubmit(onSubmit)}
        className="space-y-4"
      >
        <FormField
          control={form.control}
          name="type"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Что это за место</FormLabel>
              <div className="flex flex-wrap gap-2">
                {POINT_TYPES.map((option) => (
                  <button
                    key={option.value}
                    type="button"
                    onClick={() => handleTypeChange(option.value)}
                    className={
                      "flex items-center gap-1 rounded-full border px-3 py-1.5 text-sm transition-colors " +
                      (field.value === option.value
                        ? "border-blue-500 bg-blue-50 text-blue-700 font-medium"
                        : "border-slate-200 text-slate-600 hover:bg-slate-50")
                    }
                  >
                    <span>{option.emoji}</span>
                    {option.name}
                  </button>
                ))}
              </div>
              <FormMessage />
            </FormItem>
          )}
        />

        <FormField control={form.control} name="address" render={() => (
        <FormItem>
          <FormLabel>Адрес</FormLabel>
          <div ref={menu.box} className="relative">
            <FormControl>
              <Input
                placeholder="Введите адрес или выберите на карте"
                disabled={pending}
                value={address}
                onChange={(e) => handleAddressChange(e.target.value)}
                {...menu.input}
                autoComplete="off"
              />
            </FormControl>
            {isSearching && (
              <Loader2 className="absolute right-3 top-1/2 -translate-y-1/2 w-4 h-4 animate-spin text-slate-400" />
            )}
            {menu.visible && (
              <ul id={menu.id} role="listbox" className="absolute z-50 mt-1 w-full max-h-60 overflow-y-auto rounded-md border border-slate-200 bg-white shadow-lg">
                {suggestions.map((suggestion, index) => (
                  <li {...menu.option(index)} key={`${suggestion.latitude},${suggestion.longitude},${index}`}>
                    <button
                      type="button"
                      tabIndex={-1} onClick={() => selectSuggestion(suggestion)}
                      className="block w-full text-left px-3 py-2 text-sm text-slate-700 hover:bg-slate-100"
                    >
                      {suggestion.displayName}
                    </button>
                  </li>
                ))}
              </ul>
            )}
          </div>
          <FormMessage />
          {hasCoords && (
            <p className="text-xs text-emerald-600">✓ Координаты определены</p>
          )}
        </FormItem>)} />

        <FormField
          control={form.control}
          name="transport"
          render={({ field }) => (
            <FormItem>
              <FormLabel>Как планируете добираться до этой точки?</FormLabel>
              <div className="grid grid-cols-3 gap-2">
                {TRANSPORT_CHOICES.map((choice) => (
                  <button
                    key={choice.value}
                    type="button"
                    onClick={() => field.onChange(choice.value)}
                    className={
                      "flex flex-col items-center justify-center gap-1 rounded-lg border py-2 text-xs transition-colors " +
                      (field.value === choice.value
                        ? "border-blue-500 bg-blue-50 text-blue-700 font-medium"
                        : "border-slate-200 text-slate-600 hover:bg-slate-50")
                    }
                  >
                    <span className="text-lg">{choice.emoji}</span>
                    {choice.label}
                  </button>
                ))}
              </div>
              <FormMessage />
            </FormItem>
          )}
        />

        {/* Smart defaults are applied from the type; fine-tuning is optional. */}
        <div className="rounded-md bg-slate-50 p-3">
          <button
            type="button"
            onClick={() => setShowAdvanced((v) => !v)}
            className="flex items-center justify-between w-full text-sm text-slate-700"
          >
            <span className="flex items-center gap-2">
              <SlidersHorizontal className="w-4 h-4 text-slate-500" />
              Время в пути: до {travelTime[0]} мин · к {String(arrivalHour).padStart(2, "0")}:00
            </span>
            <span className="text-slate-400" aria-label={showAdvanced ? "Скрыть настройки" : "Изменить время"}>
              {showAdvanced ? (
                <ChevronUp className="w-4 h-4" />
              ) : (
                <ChevronDown className="w-4 h-4" />
              )}
            </span>
          </button>

          {showAdvanced && (
            <div className="mt-4 space-y-4">
              <div className="space-y-2">
                <Label>Максимальное время в пути: {travelTime[0]} мин</Label>
                <Slider
                  value={travelTime}
                  onValueChange={setTravelTime}
                  max={60}
                  min={10}
                  step={5}
                  className="w-full"
                />
                <div className="flex justify-between text-xs text-slate-500">
                  <span>10 мин</span>
                  <span>60 мин</span>
                </div>
              </div>

              <FormField
                control={form.control}
                name="arrivalHour"
                render={({ field }) => (
                  <FormItem>
                    <FormLabel>К какому часу нужно приехать (МСК)</FormLabel>
                    <Select
                      onValueChange={(v) => field.onChange(parseInt(v, 10))}
                      value={String(field.value)}
                    >
                      <FormControl>
                        <SelectTrigger>
                          <SelectValue />
                        </SelectTrigger>
                      </FormControl>
                      <SelectContent>
                        {arrivalHourOptions.map((option) => (
                          <SelectItem key={option.value} value={String(option.value)}>
                            {option.label}
                          </SelectItem>
                        ))}
                      </SelectContent>
                    </Select>
                    <p className="text-xs text-slate-500">
                      Время выезда оцениваем по вашему лимиту на дорогу.
                    </p>
                    <FormMessage />
                  </FormItem>
                )}
              />
            </div>
          )}
        </div>

        {/* The submit button lives in the panel footer, outside this scroll
            area — see ControlPanel. It targets this form by id. */}
      </form>
    </Form>
  );
}
