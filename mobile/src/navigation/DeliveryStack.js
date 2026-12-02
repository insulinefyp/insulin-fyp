import { createNativeStackNavigator } from '@react-navigation/native-stack';
import DeliveryScreen from '../screens/DeliveryScreen';
import DeliveryHistoryScreen from '../screens/delivery/DeliveryHistoryScreen';

const Stack = createNativeStackNavigator();

export default function DeliveryStack() {
  return (
    <Stack.Navigator>
      <Stack.Screen
        name="DeliveryHome"
        component={DeliveryScreen}
        options={{ title: 'Delivery' }}
      />
      <Stack.Screen
        name="DeliveryHistory"
        component={DeliveryHistoryScreen}
        options={{ title: 'Delivery records' }}
      />
    </Stack.Navigator>
  );
}
