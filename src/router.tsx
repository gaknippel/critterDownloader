import { createBrowserRouter } from 'react-router-dom'
import App from './App'  
import Home from './pages/Home/Home'
import About from './pages/About/About'
import Download from './pages/Download/Download'
import Settings from './pages/Settings/Settings'
import History from './pages/History/History'
import Editor from './pages/Editor/Editor'
import VideoEditor from './pages/VideoEditor/VideoEditor'
import Photos from './pages/Photos/Photos'
import ErrorScreen from './components/ErrorScreen'


const router = createBrowserRouter([
  {
    path: '/',
    element: <App />,
    // the app shell itself crashed: full-window error screen (with its own title bar)
    errorElement: <ErrorScreen standalone />,
    children: [
      {
        // a page crashed: error screen in place of the page, title bar + sidebar keep working
        errorElement: <ErrorScreen />,
        children: [
      {
        index: true,
        element: <Home />,
      },
      {
        path: 'about',
        element: <About />,
      },
      {
        path: 'download',
        element: <Download />,
      },
      {
        path: 'history',
        element: <History />,
      },
      {
        path: 'editor',
        element: <Editor />,
      },
      {
        path: 'video-editor',
        element: <VideoEditor />,
      },
      {
        path: 'photos',
        element: <Photos />,
      },
      {
        path: 'settings',
        element: <Settings />,
      },
        ],
      },
    ],
  },
])

export default router