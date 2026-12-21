import { getFestiveSnowfallAtom } from '~/store/festiveSnowfall';
import ToggleSwitch from '../ToggleSwitch';
import { useAuthContext } from '~/hooks';

/**
 * Per-account opt-out for the New Year snowfall overlay (Dec 15 – Jan 15).
 * The atom is keyed by the signed-in user id, so accounts sharing a browser
 * keep independent choices.
 */
const FestiveSnowfallToggle = () => {
  const { user } = useAuthContext();

  return (
    <ToggleSwitch
      stateAtom={getFestiveSnowfallAtom(user?.id)}
      localizationKey="com_nav_festive_snowfall"
      hoverCardText="com_nav_festive_snowfall_info"
      switchId="festiveSnowfall"
    />
  );
};

export default FestiveSnowfallToggle;
